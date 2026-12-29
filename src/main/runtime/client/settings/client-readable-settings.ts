import type { ClientReadableSettingKey } from '#shared/rpc-contract/client-ui/client-settings-rpc-results'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { nativeChatPickerMostUsedCount } from '#shared/native-chat/settings/native-chat-appearance-settings'
import { normalizeNewTabMenuLayout } from '../../../../shared/new-tab-menu/new-tab-menu-layout'
import { normalizePRAutoRefreshCadence } from '../../../../shared/source-control/hosted-review/review-refresh-policy'
import { normalizeSourceControlGroupOrder } from '../../../../shared/source-control/listing/source-control-group-order'
import { TERMINAL_DEFAULT_WORD_SEPARATOR } from '../../../../shared/terminal/input/terminal-word-separator'
import { normalizeDesktopTerminalScrollbackRows } from '../../../../shared/terminal/replay/terminal-scrollback-policy'
import { TASK_PROVIDERS } from '../../../../shared/work-items/task-providers'

type ClientReadableSetting<K extends keyof GlobalSettings> = {
  /** What clients receive for the saved value, which can be missing or damaged. */
  read: (saved: GlobalSettings[K] | undefined) => GlobalSettings[K]
  /** Paired browsers merge update replies into their own settings; this lets them keep their own value. */
  leftOutOfUpdateReply?: true
  /** Main ignores a value from this computer's window that is not true or false. */
  windowMustSendBoolean?: NonNullable<GlobalSettings[K]> extends boolean ? true : never
}

const ON_UNLESS_OFF = { read: (saved: boolean | undefined) => saved !== false }
const OFF_UNLESS_ON = { read: (saved: boolean | undefined) => saved === true }

/**
 * Settings a phone or paired client reads from this host, each worked out from its own saved value.
 * They are sent in this order. One that needs more than its own value belongs in `get()` instead.
 * Existing read-only ones without `leftOutOfUpdateReply` are in update replies today; keep them there.
 */
const CLIENT_READABLE_SETTINGS = {
  agentStatusHooksEnabled: ON_UNLESS_OFF,
  claudeSubagentNavigationEnabled: ON_UNLESS_OFF,
  // Phones honor this Copy option; a host too old to send it means on (#19770).
  terminalCopyTrimsGutter: ON_UNLESS_OFF,
  terminalScrollOnUserInput: { ...ON_UNLESS_OFF, leftOutOfUpdateReply: true },
  // Phones size their terminal scrollback and word selection the way this desktop's terminals do.
  terminalScrollbackRows: { read: normalizeDesktopTerminalScrollbackRows },
  terminalWordSeparator: { read: (saved) => saved ?? TERMINAL_DEFAULT_WORD_SEPARATOR },
  defaultTaskSource: { read: (saved) => saved ?? 'github' },
  defaultTaskViewPreset: { read: (saved) => saved ?? 'issues' },
  visibleTaskProviders: { read: (saved) => saved ?? [...TASK_PROVIDERS] },
  defaultRepoSelection: { read: (saved) => saved ?? null },
  // Persisted settings can violate the paired client's string-array contract.
  defaultLinearTeamSelection: {
    read: (saved) =>
      Array.isArray(saved) ? saved.filter((id): id is string => typeof id === 'string') : null
  },
  githubProjects: { read: (saved) => saved },
  experimentalNewWorktreeCardStyle: OFF_UNLESS_ON,
  experimentalWorktreeCardV2: OFF_UNLESS_ON,
  skillsPageAvailable: OFF_UNLESS_ON,
  worktreeCardStyleInSettings: OFF_UNLESS_ON,
  worktreeCardDetailsRow: ON_UNLESS_OFF,
  compactWorktreeCards: OFF_UNLESS_ON,
  showPinnedWorktreesInGroups: { ...OFF_UNLESS_ON, leftOutOfUpdateReply: true },
  minimaxGroupId: { read: (saved) => saved ?? '' },
  minimaxUsageModels: { read: (saved) => saved ?? 'general' },
  minimaxEndpoint: { read: (saved) => saved ?? 'overseas' },
  zcodePlanSite: { read: (saved) => saved ?? 'zai' },
  prBotAuthorOverrides: { read: (saved) => saved ?? [] },
  // Paired clients order their Source Control lists the way this desktop does.
  sourceControlGroupOrder: { read: normalizeSourceControlGroupOrder },
  sourceControlCompareAgainstUpstream: OFF_UNLESS_ON,
  prAutoRefresh: { read: normalizePRAutoRefreshCadence },
  diffShowWhitespace: OFF_UNLESS_ON,
  // Paired clients render the same + menu customization they can edit.
  newTabMenuLayout: { read: normalizeNewTabMenuLayout },
  floatingTerminalNewTabMenuLayout: { read: normalizeNewTabMenuLayout },
  nativeChatTurnDiffSummary: {
    ...ON_UNLESS_OFF,
    leftOutOfUpdateReply: true,
    windowMustSendBoolean: true
  },
  // One switch for this computer's menu, its phones and its paired browsers.
  nativeChatPickerMostUsed: OFF_UNLESS_ON,
  nativeChatPickerMostUsedCount: {
    read: (saved) => nativeChatPickerMostUsedCount({ nativeChatPickerMostUsedCount: saved })
  },
  nativeChatLinkBareGitHubReferences: {
    ...ON_UNLESS_OFF,
    leftOutOfUpdateReply: true,
    windowMustSendBoolean: true
  }
} as const satisfies { readonly [K in ClientReadableSettingKey]: ClientReadableSetting<K> }

type Declared = typeof CLIENT_READABLE_SETTINGS
type KeyFlagged<Flag extends string> = {
  [K in keyof Declared]: Declared[K] extends Readonly<Record<Flag, true>> ? K : never
}[keyof Declared]

export type ClientReadableSettings = Pick<GlobalSettings, ClientReadableSettingKey>
export type SettingLeftOutOfUpdateReply = KeyFlagged<'leftOutOfUpdateReply'>

const DECLARATIONS: { readonly [K in keyof Declared]: ClientReadableSetting<K> } =
  CLIENT_READABLE_SETTINGS

function isClientReadableSettingKey(key: string): key is keyof Declared {
  return Object.hasOwn(CLIENT_READABLE_SETTINGS, key)
}

const KEYS = Object.keys(CLIENT_READABLE_SETTINGS).filter(isClientReadableSettingKey)

export const SETTINGS_WINDOW_MUST_SEND_AS_BOOLEAN = KEYS.filter(
  (key) => DECLARATIONS[key].windowMustSendBoolean
)

export function projectClientReadableSettings(
  settings: Partial<ClientReadableSettings>
): ClientReadableSettings {
  const read = <K extends keyof Declared>(key: K) => DECLARATIONS[key].read(settings[key])
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every declared key is read by its own typed reader.
  return Object.fromEntries(KEYS.map((key) => [key, read(key)])) as ClientReadableSettings
}

export function withoutSettingsLeftOutOfUpdateReply<T extends object>(
  reply: T
): Omit<T, SettingLeftOutOfUpdateReply> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the flagged keys are dropped.
  return Object.fromEntries(
    Object.entries(reply).filter(
      ([key]) => !(isClientReadableSettingKey(key) && DECLARATIONS[key].leftOutOfUpdateReply)
    )
  ) as Omit<T, SettingLeftOutOfUpdateReply>
}
