import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { emitBrowserExtensionEvent } from '../api-runtime/browser-extension-api-host'
import {
  BrowserExtensionApiError,
  defineBrowserExtensionMethod,
  extensionHasPermission,
  registerBrowserExtensionNamespace,
  type BrowserExtensionCaller,
  type BrowserExtensionMethod
} from '../api-runtime/browser-extension-namespace-registry'
import {
  getBrowserExtensionProfileStateStore,
  type BrowserExtensionProfileState
} from '../profile-storage/browser-extension-profile-state-store'
import { getBrowserExtensionInstallStore } from '../installation/browser-extension-install-store'
import {
  getBrowserExtensionSessionForProfile,
  isBrowserExtensionStartingInProfile
} from '../profile-sessions/browser-extension-session-loader'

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

/** Has the permission and is loaded, or enabled and still starting. */
function canControlPrivacy(
  session: Electron.Session,
  profileId: string,
  extensionId: string
): boolean {
  const loaded = session.extensions.getExtension(extensionId)
  if (loaded) {
    return extensionHasPermission(loaded, 'privacy', session)
  }
  const starting = isBrowserExtensionStartingInProfile(profileId, extensionId)
    ? getBrowserExtensionInstallStore().get(extensionId)
    : null
  return (
    starting !== null &&
    extensionHasPermission(
      { id: extensionId, manifest: { permissions: starting.permissions } },
      'privacy',
      session
    )
  )
}

function activePrivacyState(
  session: Electron.Session,
  profileId: string,
  saved: Record<string, BrowserExtensionProfileState>
): Record<string, BrowserExtensionProfileState> {
  return Object.fromEntries(
    Object.entries(saved).filter(
      ([extensionId, state]) =>
        Object.keys(state.privacy).length > 0 && canControlPrivacy(session, profileId, extensionId)
    )
  )
}

function readActiveProfile(
  caller: BrowserExtensionCaller
): Record<string, BrowserExtensionProfileState> {
  const saved = getBrowserExtensionProfileStateStore().readProfile(caller.browserProfileId)
  if (!saved) {
    throw new BrowserExtensionApiError('Could not read the saved settings')
  }
  return activePrivacyState(caller.session, caller.browserProfileId, saved)
}

function emitSettingChange(
  session: Electron.Session,
  setting: string,
  before: Record<string, BrowserExtensionProfileState>,
  after: Record<string, BrowserExtensionProfileState>
): void {
  emitBrowserExtensionEvent({ session }, 'privacy', `${setting}.onChange`, (extension) => {
    const previous = resolvePrivacySetting(setting, extension.id, before)
    const next = resolvePrivacySetting(setting, extension.id, after)
    return previous.value === next.value && previous.levelOfControl === next.levelOfControl
      ? null
      : [next]
  })
}

/** Raises onChange where an extension's saved settings start (`active`) or stop applying. */
export function emitBrowserExtensionPrivacyTransition(
  session: Electron.Session,
  profileId: string,
  extensionId: string,
  active: boolean
): void {
  // Why: a profile stopping all its extensions detaches first; an event would restart their workers.
  if (getBrowserExtensionSessionForProfile(profileId) !== session) {
    return
  }
  const saved = getBrowserExtensionProfileStateStore().readProfile(profileId)
  const state = saved?.[extensionId]
  if (!saved || !state || Object.keys(state.privacy).length === 0) {
    return
  }
  const { [extensionId]: _changed, ...others } = activePrivacyState(session, profileId, saved)
  const withExtension = { ...others, [extensionId]: state }
  for (const setting of Object.keys(state.privacy)) {
    emitSettingChange(
      session,
      setting,
      active ? others : withExtension,
      active ? withExtension : others
    )
  }
}

export function noteBrowserExtensionPrivacyLifecycle(
  session: Electron.Session,
  profileId: string,
  extension: Electron.Extension,
  loaded: boolean
): void {
  // One still starting already counted as active, so its load changes nothing.
  if (
    extensionHasPermission(extension, 'privacy', session) &&
    !(loaded && isBrowserExtensionStartingInProfile(profileId, extension.id))
  ) {
    emitBrowserExtensionPrivacyTransition(session, profileId, extension.id, loaded)
  }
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
