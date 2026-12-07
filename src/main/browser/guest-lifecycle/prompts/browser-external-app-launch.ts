import { app, shell } from 'electron'

import { DOC_PREVIEW_SCHEME } from '../../../../shared/document-preview/doc-preview-scheme'
import { BROWSER_EXTENSION_API_SCHEME } from '../../../../shared/browser/extensions/browser-extension-worker-api'
import { browserExternalAppPermission } from '../../../../shared/browser/site-settings/browser-site-permission'
import { browserSessionSitePermissions } from '../../site-settings/permissions/browser-site-permission-memory'
import {
  BROWSER_GUEST_INPUT_GESTURE_WINDOW_MS,
  getLastBrowserGuestInputInSession,
  isRecentBrowserGuestInput
} from '../input/browser-guest-input-gesture'
import { openBrowserPagePrompt, type BrowserPagePromptTarget } from './browser-page-prompts'
import {
  attributeBrowserExternalAppRequest,
  type BrowserExternalAppRequestSource
} from './browser-external-app-attribution'
import { takeBrowserExternalAppAutoLaunch } from './browser-external-app-auto-launch-budget'
import { browserGuestAttachment, browserGuestDrive } from './browser-external-app-guest-state'

// Deny web/internal schemes and Chrome's kDeniedSchemes (scripts, shell folders, shares).
const NEVER_EXTERNAL_APP_PROTOCOLS: ReadonlySet<string> = new Set([
  'about:',
  'afp:',
  'blob:',
  'chrome:',
  // Why: extension pages and Orca's extension API are browser-internal, as in Chrome.
  'chrome-extension:',
  `${BROWSER_EXTENSION_API_SCHEME}:`,
  'data:',
  'devtools:',
  'disk:',
  'disks:',
  'file:',
  'filesystem:',
  'hcp:',
  'http:',
  'https:',
  'ie.http:',
  'javascript:',
  'ms-help:',
  'nntp:',
  'res:',
  'shell:',
  'vbscript:',
  'view-source:',
  'vnd.ms.radio:',
  `${DOC_PREVIEW_SCHEME}:`
])

export function toBrowserExternalAppUrl(rawUrl: string | undefined): URL | null {
  if (!rawUrl) {
    return null
  }
  try {
    const url = new URL(rawUrl)
    return NEVER_EXTERNAL_APP_PROTOCOLS.has(url.protocol) ? null : url
  } catch {
    return null
  }
}

function externalAppName(url: string): string | null {
  // Linux returns a .desktop file ID rather than a display name.
  if (process.platform === 'linux') {
    return null
  }
  try {
    return app.getApplicationNameForProtocol(url) || null
  } catch {
    return null
  }
}

async function launchExternalApp(url: string): Promise<'failed' | undefined> {
  try {
    await shell.openExternal(url)
    return undefined
  } catch (error) {
    console.warn('[browser] Could not open link in another app:', error)
    return 'failed'
  }
}

/** A streamed server page's link the user chose to open here; the same schemes are refused as for local pages. */
export async function openStreamedBrowserExternalAppLink(rawUrl: unknown): Promise<boolean> {
  const url = typeof rawUrl === 'string' ? toBrowserExternalAppUrl(rawUrl) : null
  return url !== null && (await launchExternalApp(url.href)) !== 'failed'
}

function pageUrl(contents: Electron.WebContents): string | null {
  try {
    return contents.getURL()
  } catch {
    return null
  }
}

function hasExternalAppHandler(url: string): boolean {
  try {
    return app.getApplicationNameForProtocol(url) !== ''
  } catch {
    return false
  }
}

// Wall-clock, like input timestamps. Input up to `clicksSpentUntil` already paid for the launch at
// `at`, made by the main-frame document `document` had committed.
type LastLaunch = { at: number; clicksSpentUntil: number; document: number | undefined }
const lastLaunch = new WeakMap<Electron.WebContents, LastLaunch>()

// Main-frame commits: a launch failing after one belongs to a page that is gone.
const committedDocuments = new WeakMap<Electron.WebContents, number>()

/** Called on each main-frame commit (not starts or in-page moves). */
export function noteBrowserGuestMainFrameCommitted(guest: Electron.WebContents): void {
  committedDocuments.set(guest, (committedDocuments.get(guest) ?? 0) + 1)
}

/** When the desktop user last clicked this page, if just now; agents' and other pages' input don't count. */
function desktopUserClickAt(guest: Electron.WebContents, now: number): number | null {
  const input = getLastBrowserGuestInputInSession(guest.session)
  return input &&
    !input.byAgent &&
    input.guestWebContentsId === guest.id &&
    isRecentBrowserGuestInput(input.at, now)
    ? input.at
    : null
}

type ShownPromptTarget = Exclude<
  BrowserPagePromptTarget,
  'awaiting-registration' | 'stream-viewers'
>

/** A live window shows the prompt here: not a streamed page, nor one still awaiting registration. */
function isShownPromptTarget(target: BrowserPagePromptTarget | null): target is ShownPromptTarget {
  return target !== null && typeof target === 'object' && !target.renderer.isDestroyed()
}

/** An Orca tab shown here, not a standalone popup window: only tabs may open apps unasked. */
function isNonStandaloneTabTarget(target: BrowserPagePromptTarget | null): boolean {
  return isShownPromptTarget(target) && target.standaloneWindow !== true
}

export type BrowserExternalAppLaunchRequest = {
  requester: Electron.WebContents
  target: BrowserPagePromptTarget | null
  rawUrl: string | undefined
  source: BrowserExternalAppRequestSource
  /** An agent drives the page, or did since the desktop user last touched it. Read at admission. */
  isAgentLed: () => boolean
  /**
   * What keeps the desktop user's click from opening the app: an agent's lead or an external drive
   * mark, both of which that click clears, so only ones added since count, or an agent command
   * still running, which the click does not stop. Not the cooldown after an agent's last command,
   * which still keeps unclicked launches asking. Defaults to isAgentLed.
   */
  isClickBlocked?: () => boolean
  /** The guest's current attachment; changes or clears when the page is retired or re-registered. */
  attachment: () => number | undefined
  /** Where the page asks now, re-read when a launch fails later. */
  resolveTarget: () => BrowserPagePromptTarget | null
}

/**
 * Require a prompt so pages cannot launch apps unasked. A saved "Always allow" opens the app on the
 * desktop user's own fresh click, or, within a small budget, when the tab's main frame navigates
 * itself there; a streamed page's viewer opens the link itself, never the server.
 */
export function requestBrowserExternalAppLaunch(args: BrowserExternalAppLaunchRequest): boolean {
  const { requester, target } = args
  const url = toBrowserExternalAppUrl(args.rawUrl)
  if (!url || requester.isDestroyed()) {
    return false
  }
  const scheme = url.protocol.slice(0, -1)
  const permission = browserExternalAppPermission(scheme)
  const streamed = target === 'stream-viewers'
  const { origin, site, autoAdmissible } = attributeBrowserExternalAppRequest(
    args.source,
    pageUrl(requester)
  )
  // A server's remembered answers would launch apps on the server, so streamed pages always ask.
  const memory =
    target && !streamed && site ? browserSessionSitePermissions(requester.session) : null
  const rememberSite = memory ? site : null
  const allowed = rememberSite !== null && memory?.get(rememberSite, permission) === 'allow'
  const prompt = (
    promptTarget: BrowserPagePromptTarget | null
  ): ReturnType<typeof openBrowserPagePrompt> =>
    openBrowserPagePrompt({
      kind: 'external-app',
      requester,
      target: promptTarget,
      details: () =>
        streamed
          ? { appName: null, scheme, origin, rememberSite: null, url: url.href }
          : {
              appName: externalAppName(url.href),
              scheme,
              origin,
              rememberSite,
              alreadyAllowed: allowed
            },
      parseAnswer: (value) => (value === true || value === 'always' ? value : undefined),
      settle: (answer) => {
        if (!answer || streamed) {
          return undefined
        }
        if (answer === 'always' && rememberSite) {
          memory?.set(rememberSite, [permission], 'allow')
        }
        // The click that raised this prompt is spent; clicks after the answer are new.
        const answeredAt = Date.now()
        lastLaunch.set(requester, {
          at: answeredAt,
          clicksSpentUntil: answeredAt,
          document: committedDocuments.get(requester)
        })
        return launchExternalApp(url.href)
      }
    })
  const launch = (): void => {
    const document = committedDocuments.get(requester)
    const attachment = args.attachment()
    void launchExternalApp(url.href).then((result) => {
      // A failed launch asks instead, so Open can report why nothing opened, unless the page
      // that asked was replaced, retired or closed meanwhile.
      if (
        result !== 'failed' ||
        attachment === undefined ||
        requester.isDestroyed() ||
        committedDocuments.get(requester) !== document ||
        args.attachment() !== attachment
      ) {
        return
      }
      const liveTarget = args.resolveTarget()
      if (isShownPromptTarget(liveTarget)) {
        prompt(liveTarget)
      }
    })
  }
  const now = Date.now()
  const previous = lastLaunch.get(requester)
  const clickAt = desktopUserClickAt(requester, now)
  // The desktop user's click clears the page's agent lead and external drive marks, but not the
  // cooldown after an agent's last command, which only keeps unclicked launches asking. A lead or
  // mark added since the click, or an agent command still running, means something else may have
  // made this request, and it asks.
  const clickBlocked = args.isClickBlocked ? args.isClickBlocked() : args.isAgentLed()
  if (clickAt !== null && !clickBlocked) {
    if (allowed) {
      // As in Chrome, one click opens one app; the page's other attempts from it are dropped.
      const spent = previous !== undefined && clickAt <= previous.clicksSpentUntil
      if (spent && isRecentBrowserGuestInput(previous.at, now)) {
        return true
      }
      // The OS handler lookup blocks the main thread, so it runs only for an unspent click.
      if (!spent && hasExternalAppHandler(url.href)) {
        // A click's release comes after its press launched the app, so it is spent too.
        lastLaunch.set(requester, {
          at: now,
          clicksSpentUntil: now + BROWSER_GUEST_INPUT_GESTURE_WINDOW_MS,
          document: committedDocuments.get(requester)
        })
        launch()
        return true
      }
    }
  } else if (allowed && autoAdmissible && isNonStandaloneTabTarget(target) && !args.isAgentLed()) {
    // Unasked launches trust that a frame's navigation attempts belong to the document it has
    // committed. Verified on Electron 45.4.1 / Chromium 156.0.8078.100 by
    // tests/tools/webview-principal-trace (load and commit races, same- and cross-site). Not covered:
    // back/forward cache restores, prerendered or speculative frames, history traversals and other
    // Electron versions. Rerun that trace whenever Electron is upgraded.
    // One page load that tries twice opens one app; a page committed since is a new load.
    if (
      previous !== undefined &&
      previous.document === committedDocuments.get(requester) &&
      isRecentBrowserGuestInput(previous.at, now)
    ) {
      return true
    }
    // Spent before the handler lookup, so a site with no handler can't block the main thread.
    if (
      takeBrowserExternalAppAutoLaunch(`${memory?.scope}\0${rememberSite}\0${scheme}`) &&
      hasExternalAppHandler(url.href)
    ) {
      // Not a click: a real click right after still opens the app.
      lastLaunch.set(requester, {
        at: now,
        clicksSpentUntil: previous?.clicksSpentUntil ?? 0,
        document: committedDocuments.get(requester)
      })
      launch()
      return true
    }
  }
  const opening = prompt(target)
  // Keep blocking the link even when a quiet or busy page suppresses the prompt.
  return opening !== 'no-window'
}

/** The browser manager's view of a guest that asks to open another app. */
export function requestBrowserExternalAppLaunchForGuest(
  manager: {
    /** An agent leads the guest now, without the cooldown after its last command. */
    isAgentLedGuest: (guestWebContentsId: number) => boolean
    /** An agent command is running on the guest's page, which a desktop click doesn't stop. */
    isAgentCommandRunningForGuest: (guestWebContentsId: number) => boolean
    /** Leads it, or used its page within the cooldown. */
    isAgentLeadingGuest: (guestWebContentsId: number) => boolean
    resolvePagePromptTarget: (guest: Electron.WebContents) => BrowserPagePromptTarget | null
  },
  guest: Electron.WebContents,
  rawUrl: string | undefined,
  source: BrowserExternalAppRequestSource
): boolean {
  return requestBrowserExternalAppLaunch({
    requester: guest,
    target: manager.resolvePagePromptTarget(guest),
    rawUrl,
    source,
    isAgentLed: () => manager.isAgentLeadingGuest(guest.id) || browserGuestDrive(guest) !== null,
    isClickBlocked: () =>
      manager.isAgentLedGuest(guest.id) ||
      manager.isAgentCommandRunningForGuest(guest.id) ||
      browserGuestDrive(guest) !== null,
    attachment: () => browserGuestAttachment(guest.id),
    resolveTarget: () => manager.resolvePagePromptTarget(guest)
  })
}
