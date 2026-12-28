import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import {
  emitBrowserExtensionEvent,
  getBrowserExtensionProfileIdForSession
} from '../api-runtime/browser-extension-api-host'
import {
  BrowserExtensionApiError,
  defineBrowserExtensionMethod,
  registerBrowserExtensionNamespace,
  type BrowserExtensionCaller,
  type BrowserExtensionMethod
} from '../api-runtime/browser-extension-namespace-registry'
import {
  getBrowserExtensionProfileStateStore,
  type BrowserExtensionProfileState
} from '../profile-storage/browser-extension-profile-state-store'

/**
 * chrome.privacy as types.ChromeSetting objects. Orca has no built-in password manager or
 * autofill, so the `services` values are bookkeeping that password managers read back; the
 * network and websites settings report Chrome's defaults and are not controllable here.
 */

const CONTROLLABLE_DEFAULTS: Record<string, boolean> = {
  'services.passwordSavingEnabled': true,
  'services.autofillEnabled': true,
  'services.autofillAddressEnabled': true,
  'services.autofillCreditCardEnabled': true
}

const FIXED_DEFAULTS: Record<string, unknown> = {
  'network.networkPredictionEnabled': true,
  'network.webRTCIPHandlingPolicy': 'default',
  'websites.thirdPartyCookiesAllowed': true,
  'websites.hyperlinkAuditingEnabled': true,
  'websites.referrersEnabled': true,
  'websites.doNotTrackEnabled': false,
  'websites.protectedContentEnabled': true,
  // Off in Orca: no Google error-page suggestions, and Electron ships no Privacy Sandbox APIs.
  'services.alternateErrorPagesEnabled': false,
  'websites.topicsEnabled': false,
  'websites.fledgeEnabled': false,
  'websites.adMeasurementEnabled': false
}

type LevelOfControl =
  | 'not_controllable'
  | 'controlled_by_other_extensions'
  | 'controllable_by_this_extension'
  | 'controlled_by_this_extension'

type SettingValue = { value: unknown; levelOfControl: LevelOfControl }

/** Chrome: the most recent setter wins; every other extension sees it as controlled by another. */
export function resolvePrivacySetting(
  setting: string,
  extensionId: string,
  stateByExtension: Record<string, Pick<BrowserExtensionProfileState, 'privacy'>>
): SettingValue {
  if (!(setting in CONTROLLABLE_DEFAULTS)) {
    return { value: FIXED_DEFAULTS[setting], levelOfControl: 'not_controllable' }
  }
  let winner: { extensionId: string; value: unknown; setAt: number } | null = null
  for (const [candidateId, state] of Object.entries(stateByExtension)) {
    const entry = state.privacy[setting]
    if (
      entry &&
      (!winner ||
        entry.setAt > winner.setAt ||
        (entry.setAt === winner.setAt && candidateId < winner.extensionId))
    ) {
      winner = { extensionId: candidateId, value: entry.value, setAt: entry.setAt }
    }
  }
  if (!winner) {
    return {
      value: CONTROLLABLE_DEFAULTS[setting],
      levelOfControl: 'controllable_by_this_extension'
    }
  }
  return {
    value: winner.value,
    levelOfControl:
      winner.extensionId === extensionId
        ? 'controlled_by_this_extension'
        : 'controlled_by_other_extensions'
  }
}

const detailsSchema = lazyZodSchema(() => z.object({ incognito: z.boolean() }).partial().loose())
const setSchema = lazyZodSchema(() =>
  z.object({ value: z.unknown(), scope: z.string() }).partial().loose()
)

function hasPrivacyPermission(
  extension: Electron.Extension,
  state: Pick<BrowserExtensionProfileState, 'grantedPermissions'>
): boolean {
  const declared: unknown = extension.manifest?.permissions
  return (
    (Array.isArray(declared) && declared.includes('privacy')) ||
    state.grantedPermissions.includes('privacy')
  )
}

function activePrivacyState(
  session: Electron.Session,
  saved: Record<string, BrowserExtensionProfileState>,
  excludeExtensionId?: string
): Record<string, BrowserExtensionProfileState> {
  const active: Record<string, BrowserExtensionProfileState> = {}
  for (const extension of session.extensions.getAllExtensions()) {
    if (extension.id === excludeExtensionId) {
      continue
    }
    const state = saved[extension.id]
    if (state && hasPrivacyPermission(extension, state)) {
      active[extension.id] = state
    }
  }
  return active
}

function readActiveProfile(
  caller: BrowserExtensionCaller
): Record<string, BrowserExtensionProfileState> {
  const saved = getBrowserExtensionProfileStateStore().readProfile(caller.browserProfileId)
  if (!saved) {
    throw new BrowserExtensionApiError('Could not read the saved settings')
  }
  return activePrivacyState(caller.session, saved)
}

function emitSettingChange(
  session: Electron.Session,
  setting: string,
  before: Record<string, Pick<BrowserExtensionProfileState, 'privacy'>>,
  after: Record<string, Pick<BrowserExtensionProfileState, 'privacy'>>,
  skipExtensionId?: string
): void {
  emitBrowserExtensionEvent({ session }, 'privacy', `${setting}.onChange`, (extension) => {
    if (extension.id === skipExtensionId) {
      return null
    }
    const previous = resolvePrivacySetting(setting, extension.id, before)
    const next = resolvePrivacySetting(setting, extension.id, after)
    return previous.value === next.value && previous.levelOfControl === next.levelOfControl
      ? null
      : [next]
  })
}

function emitPrivacyTransition(
  session: Electron.Session,
  extensionId: string,
  saved: Record<string, BrowserExtensionProfileState>,
  changedState: BrowserExtensionProfileState,
  activeNow: boolean
): void {
  const settings = Object.keys(changedState.privacy).filter(
    (setting) => setting in CONTROLLABLE_DEFAULTS
  )
  if (settings.length === 0) {
    return
  }
  const withoutExtension = activePrivacyState(session, saved, extensionId)
  const withExtension = { ...withoutExtension, [extensionId]: changedState }
  const before = activeNow ? withoutExtension : withExtension
  const after = activeNow ? withExtension : withoutExtension
  for (const setting of settings) {
    emitSettingChange(session, setting, before, after, extensionId)
  }
}

const sessionActivityChecks = new WeakMap<Electron.Session, (profileId: string) => boolean>()

/** Emits privacy onChange when an extension loads or unloads in an active profile session. */
export function observeBrowserExtensionPrivacySession(
  sess: Electron.Session,
  isSessionActive: (profileId: string) => boolean = () => true
): void {
  const alreadyObserved = sessionActivityChecks.has(sess)
  sessionActivityChecks.set(sess, isSessionActive)
  if (alreadyObserved) {
    return
  }
  const onLifecycle = (extension: Electron.Extension, loaded: boolean): void => {
    const profileId = getBrowserExtensionProfileIdForSession(sess)
    const activeCheck = sessionActivityChecks.get(sess)
    if (!profileId || (activeCheck && !activeCheck(profileId))) {
      return
    }
    const saved = getBrowserExtensionProfileStateStore().readProfile(profileId)
    const changedState = saved?.[extension.id]
    if (!saved || !changedState || !hasPrivacyPermission(extension, changedState)) {
      return
    }
    emitPrivacyTransition(sess, extension.id, saved, changedState, loaded)
  }
  sess.extensions.on('extension-loaded', (_event, extension) => onLifecycle(extension, true))
  sess.extensions.on('extension-unloaded', (_event, extension) => onLifecycle(extension, false))
}

/** Emits privacy onChange when a loaded extension grants or revokes optional "privacy". */
export function notifyBrowserExtensionPrivacyPermissionChanged(
  session: Electron.Session,
  profileId: string,
  extension: Electron.Extension,
  granted: boolean
): void {
  const activeCheck = sessionActivityChecks.get(session)
  if ((activeCheck && !activeCheck(profileId)) || !session.extensions.getExtension(extension.id)) {
    return
  }
  const saved = getBrowserExtensionProfileStateStore().readProfile(profileId)
  const changedState = saved?.[extension.id]
  if (!saved || !changedState || hasPrivacyPermission(extension, changedState) !== granted) {
    return
  }
  emitPrivacyTransition(session, extension.id, saved, changedState, granted)
}

function changeSetting(
  caller: BrowserExtensionCaller,
  setting: string,
  value: { value: unknown } | null
): void {
  if (!(setting in CONTROLLABLE_DEFAULTS)) {
    throw new BrowserExtensionApiError(`${setting} cannot be changed in Orca`)
  }
  const before = readActiveProfile(caller)
  getBrowserExtensionProfileStateStore().update(
    caller.browserProfileId,
    caller.extension.id,
    (state) => {
      const privacy = { ...state.privacy }
      if (value) {
        privacy[setting] = { value: value.value, setAt: Date.now() }
      } else {
        delete privacy[setting]
      }
      return { ...state, privacy }
    }
  )
  const after = readActiveProfile(caller)
  emitSettingChange(caller.session, setting, before, after)
}

function settingMethods(setting: string): Record<string, BrowserExtensionMethod> {
  return {
    [`${setting}.get`]: defineBrowserExtensionMethod(
      z.tuple([detailsSchema.optional()]),
      (caller) => resolvePrivacySetting(setting, caller.extension.id, readActiveProfile(caller))
    ),
    [`${setting}.set`]: defineBrowserExtensionMethod(z.tuple([setSchema]), (caller, details) => {
      if (typeof details.value !== 'boolean') {
        throw new BrowserExtensionApiError('The value must be a boolean')
      }
      changeSetting(caller, setting, { value: details.value })
    }),
    [`${setting}.clear`]: defineBrowserExtensionMethod(
      z.tuple([detailsSchema.optional()]),
      (caller) => changeSetting(caller, setting, null)
    )
  }
}

export const PRIVACY_SETTINGS = [
  ...Object.keys(CONTROLLABLE_DEFAULTS),
  ...Object.keys(FIXED_DEFAULTS)
]

export function registerPrivacyNamespace(): void {
  registerBrowserExtensionNamespace('privacy', {
    permission: 'privacy',
    methods: Object.fromEntries(
      PRIVACY_SETTINGS.flatMap((setting) => Object.entries(settingMethods(setting)))
    ),
    events: PRIVACY_SETTINGS.map((setting) => `${setting}.onChange`)
  })
}
