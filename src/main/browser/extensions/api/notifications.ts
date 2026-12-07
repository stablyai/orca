import { Notification, nativeImage } from 'electron'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import {
  getChromeExtensionOrigin,
  parseChromeExtensionUrl
} from '../../../../shared/browser/extensions/browser-extension-url'
import { isBackgroundLaunch } from '../../../window/activation/foreground-activation-policy'
import {
  closeDesktopNotification,
  showDesktopNotification
} from '../../../notifications/desktop-notification'
import { emitBrowserExtensionEvent } from '../api-runtime/browser-extension-api-host'
import { resolveInsideExtensionDirectory } from '../installation/browser-extension-manifest'
import {
  BrowserExtensionApiError,
  defineBrowserExtensionMethod,
  registerBrowserExtensionNamespace,
  type BrowserExtensionCaller
} from '../api-runtime/browser-extension-namespace-registry'
import { noteBrowserExtensionUserGesture } from '../permissions/browser-extension-user-gesture'
import { noteBrowserExtensionNeedsCleanStart } from '../profile-sessions/browser-extension-idle-kept-state'

const MAX_NOTIFICATION_BUTTONS = 2
const MAX_ACCEPTED_NOTIFICATION_BUTTONS = 32

const optionsSchema = lazyZodSchema(() =>
  z
    .object({
      type: z.enum(['basic', 'image', 'list', 'progress']),
      iconUrl: z.string(),
      title: z.string(),
      message: z.string(),
      contextMessage: z.string(),
      buttons: z.array(z.object({ title: z.string() })).max(MAX_ACCEPTED_NOTIFICATION_BUTTONS),
      requireInteraction: z.boolean(),
      silent: z.boolean(),
      priority: z.number().int()
    })
    .partial()
)

type NotificationOptions = z.infer<typeof optionsSchema>

export function sanitizeNotificationOptions(options: NotificationOptions): NotificationOptions {
  if (!options.buttons) {
    return options
  }
  return {
    ...options,
    buttons: options.buttons.slice(0, MAX_NOTIFICATION_BUTTONS).map(({ title }) => ({ title }))
  }
}

type Shown = {
  options: NotificationOptions
  notification: Electron.Notification | null
}

/** Session → extension → notification id. Held so click handlers survive GC. */
const shownBySession = new WeakMap<Electron.Session, Map<string, Map<string, Shown>>>()

function shownFor(caller: BrowserExtensionCaller): Map<string, Shown> {
  let byExtension = shownBySession.get(caller.session)
  if (!byExtension) {
    byExtension = new Map()
    shownBySession.set(caller.session, byExtension)
    const owned = byExtension
    const profileId = caller.browserProfileId
    caller.session.extensions.on('extension-unloaded', (_event, extension) => {
      const shown = owned.get(extension.id)
      owned.delete(extension.id)
      // Why: the notifications close with no event, so only a clean start shows them again.
      if (shown && shown.size > 0) {
        noteBrowserExtensionNeedsCleanStart(profileId, extension.id)
      }
      for (const entry of shown?.values() ?? []) {
        detach(entry)
      }
    })
  }
  let shown = byExtension.get(caller.extension.id)
  if (!shown) {
    shown = new Map()
    byExtension.set(caller.extension.id, shown)
  }
  return shown
}

/** Why: icons come only from the extension's own package, never the web or other extensions. */
export function resolveNotificationIconPath(
  extension: Pick<Electron.Extension, 'id' | 'path'>,
  iconUrl: string | undefined
): string | null {
  if (!iconUrl) {
    return null
  }
  let url: URL
  try {
    url = new URL(iconUrl, `${getChromeExtensionOrigin(extension.id)}/`)
  } catch {
    return null
  }
  // Why not url.origin: Node reports "null" for chrome-extension: URLs.
  if (parseChromeExtensionUrl(url.toString())?.extensionId !== extension.id) {
    return null
  }
  return resolveInsideExtensionDirectory(extension.path, decodeURIComponent(url.pathname))
}

function emit(caller: BrowserExtensionCaller, event: string, args: unknown[]): void {
  emitBrowserExtensionEvent(
    { session: caller.session, extensionId: caller.extension.id },
    'notifications',
    event,
    args
  )
}

function detach(entry: Shown, closeNative = true): void {
  const { notification } = entry
  entry.notification = null
  if (notification) {
    notification.removeAllListeners()
    if (closeNative) {
      closeDesktopNotification(notification)
    }
  }
}

function show(caller: BrowserExtensionCaller, id: string, entry: Shown): void {
  // Why: background (test) launches must never put anything on the user's screen.
  if (!Notification.isSupported() || isBackgroundLaunch()) {
    return
  }
  const { options } = entry
  const iconPath = resolveNotificationIconPath(caller.extension, options.iconUrl)
  const icon = iconPath ? nativeImage.createFromPath(iconPath) : undefined
  const notification = new Notification({
    title: options.title ?? '',
    body: [options.message, options.contextMessage].filter(Boolean).join('\n'),
    silent: options.silent === true,
    timeoutType: options.requireInteraction ? 'never' : 'default',
    ...(icon && !icon.isEmpty() ? { icon } : {}),
    // Notification buttons exist only on macOS; elsewhere the body click still reaches the extension.
    // Chrome shows the first two buttons and ignores the rest.
    ...(process.platform === 'darwin' && options.buttons?.length
      ? {
          actions: options.buttons.slice(0, MAX_NOTIFICATION_BUTTONS).map((button) => ({
            type: 'button' as const,
            text: button.title
          }))
        }
      : {})
  })
  notification.on('click', () => {
    shownFor(caller).delete(id)
    detach(entry, false)
    noteBrowserExtensionUserGesture(caller.session, caller.extension.id)
    emit(caller, 'onClicked', [id])
  })
  notification.on('action', (details) => {
    noteBrowserExtensionUserGesture(caller.session, caller.extension.id)
    emit(caller, 'onButtonClicked', [id, details.actionIndex])
  })
  notification.on('close', (details) => {
    shownFor(caller).delete(id)
    emit(caller, 'onClosed', [id, details.reason !== 'timedOut'])
  })
  notification.once('failed', () => {
    shownFor(caller).delete(id)
    // Electron destroys the native notification after dispatching this failure.
    detach(entry, false)
  })
  entry.notification = notification
  showDesktopNotification(notification)
}

function create(caller: BrowserExtensionCaller, id: string, options: NotificationOptions): string {
  if (!options.type || options.title === undefined || options.message === undefined) {
    throw new BrowserExtensionApiError(
      'Some of the required properties are missing: type, title and message.'
    )
  }
  const notificationId = id || randomUUID()
  const shown = shownFor(caller)
  const previous = shown.get(notificationId)
  if (previous) {
    detach(previous)
  }
  const entry: Shown = { options: sanitizeNotificationOptions(options), notification: null }
  shown.set(notificationId, entry)
  show(caller, notificationId, entry)
  return notificationId
}

export function registerNotificationsNamespace(): void {
  registerBrowserExtensionNamespace('notifications', {
    permission: 'notifications',
    methods: {
      create: defineBrowserExtensionMethod(
        z.union([
          z.tuple([optionsSchema]),
          z.tuple([z.string().nullable().optional(), optionsSchema])
        ]),
        (caller, ...args) =>
          args.length === 2 ? create(caller, args[0] ?? '', args[1]) : create(caller, '', args[0])
      ),
      update: defineBrowserExtensionMethod(
        z.tuple([z.string(), optionsSchema]),
        (caller, id, options) => {
          const entry = shownFor(caller).get(id)
          if (!entry) {
            return false
          }
          detach(entry)
          entry.options = { ...entry.options, ...sanitizeNotificationOptions(options) }
          show(caller, id, entry)
          return true
        }
      ),
      clear: defineBrowserExtensionMethod(z.tuple([z.string()]), (caller, id) => {
        const shown = shownFor(caller)
        const entry = shown.get(id)
        if (!entry) {
          return false
        }
        shown.delete(id)
        detach(entry)
        emit(caller, 'onClosed', [id, false])
        return true
      }),
      getAll: defineBrowserExtensionMethod(z.tuple([]), (caller) =>
        Object.fromEntries([...shownFor(caller).keys()].map((id) => [id, true]))
      ),
      getPermissionLevel: defineBrowserExtensionMethod(z.tuple([]), () =>
        Notification.isSupported() ? 'granted' : 'denied'
      )
    },
    events: ['onClicked', 'onButtonClicked', 'onClosed', 'onPermissionLevelChanged']
  })
}
