import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { Translate } from '@/i18n/use-translate'
import {
  collectActivePluginCommands,
  usePluginPanelsStore
} from '@/store/plugins/catalog/plugin-contribution-catalog'
import type { PluginHostListEntry } from '../../../../shared/plugins/plugin-list-entry'
import { getLegacySearchBindings } from '../../../../shared/keybindings/definitions'
import { formatKeybindingList } from '../../../../shared/keybindings/formatting'
import { normalizeTerminalShortcutPolicy } from '../../../../shared/keybindings/effective'
import {
  planSearchShortcutOptInForSnapshot,
  type SearchShortcutOffer
} from '../../../../shared/keybindings/search-shortcut-opt-in'
import { toSearchShortcutPluginOwners } from '../../../../shared/keybindings/search-shortcut-plugin-owners'
import type {
  KeybindingFileSnapshot,
  KeybindingPlatform,
  SearchShortcutChoice,
  SearchShortcutChoiceResult
} from '../../../../shared/keybindings/types'

export type SearchShortcutOfferState = {
  offer: Exclude<SearchShortcutOffer, { kind: 'none' }>
  platform: KeybindingPlatform
  searchKeyLabel: string
  legacyKeyLabel: string
}

// These labels sit inside sentences and on the Settings toggle, so Windows/Linux read "Ctrl+Shift+J".
const KEY_LABEL_OPTIONS = { spellShiftOffMac: true } as const

// Both keys are store-owned and replaced only on change, so palette opens and keystrokes reuse one plan.
const statesBySnapshot = new WeakMap<
  KeybindingFileSnapshot,
  WeakMap<readonly PluginHostListEntry[], SearchShortcutOfferState | null>
>()

function buildOfferState(
  snapshot: KeybindingFileSnapshot,
  plugins: readonly PluginHostListEntry[]
): SearchShortcutOfferState | null {
  const offer = planSearchShortcutOptInForSnapshot(
    snapshot,
    toSearchShortcutPluginOwners(
      collectActivePluginCommands(plugins),
      snapshot.floatingWorkspaceShortcutsActive === true
    )
  )
  if (offer.kind === 'none') {
    return null
  }
  return {
    offer,
    platform: snapshot.platform,
    searchKeyLabel: formatKeybindingList(['Mod+K'], snapshot.platform, KEY_LABEL_OPTIONS),
    legacyKeyLabel: formatKeybindingList(
      getLegacySearchBindings(snapshot.platform)['worktree.palette'] ?? [],
      snapshot.platform,
      KEY_LABEL_OPTIONS
    )
  }
}

function getSearchShortcutOfferState(
  snapshot: KeybindingFileSnapshot,
  plugins: readonly PluginHostListEntry[]
): SearchShortcutOfferState | null {
  let byPlugins = statesBySnapshot.get(snapshot)
  if (!byPlugins) {
    byPlugins = new WeakMap()
    statesBySnapshot.set(snapshot, byPlugins)
  }
  if (!byPlugins.has(plugins)) {
    byPlugins.set(plugins, buildOfferState(snapshot, plugins))
  }
  return byPlugins.get(plugins) ?? null
}

/** The switch's cost and the kept legacy key, worded once for the palette card and Settings. */
export function describeSearchShortcutSwitch(
  state: SearchShortcutOfferState,
  t: Translate,
  terminalFirst: boolean
): { cost: string | null; legacy: string | null } {
  const keys = { key: state.searchKeyLabel, legacyKey: state.legacyKeyLabel }
  const mac = state.platform === 'darwin'
  const keepsLegacyKey = state.offer.kind === 'eligible' && state.offer.keepsLegacyKey
  return {
    cost: mac
      ? t('searchShortcutOptIn.costMac', '{{key}} will no longer clear the terminal.', keys)
      : // Terminal first already sends Ctrl+K to the terminal, so switching costs nothing there.
        terminalFirst
        ? null
        : t('searchShortcutOptIn.costOther', '{{key}} stops cutting terminal lines.', keys),
    legacy: keepsLegacyKey ? describeKeptLegacyKey(state.platform, state.legacyKeyLabel, t) : null
  }
}

function describeKeptLegacyKey(
  platform: KeybindingPlatform,
  legacyKey: string,
  t: Translate
): string {
  return platform === 'darwin'
    ? t('searchShortcutOptIn.legacyKeeps', '{{legacyKey}} keeps working.', { legacyKey })
    : t('searchShortcutOptIn.legacyStillWorks', '{{legacyKey}} still works.', { legacyKey })
}

export function useTerminalFirstShortcuts(): boolean {
  return useAppStoreKey(
    'settings',
    (settings) =>
      normalizeTerminalShortcutPolicy(settings?.terminalShortcutPolicy) === 'terminal-first'
  )
}

/** Cheap gate: only legacy search-cohort profiles carry `searchShortcut`, so others never plan or subscribe further. */
export function useLegacySearchShortcutSnapshot(): KeybindingFileSnapshot | null {
  return useAppStoreKey('keybindingSnapshot', (snapshot) =>
    snapshot?.searchShortcut ? snapshot : null
  )
}

/** Null when Search already has Mod+K; mount only under a non-null legacy snapshot. */
export function useSearchShortcutOfferState(
  snapshot: KeybindingFileSnapshot
): SearchShortcutOfferState | null {
  // The app shell's global shortcut hook keeps the plugin list loaded.
  return getSearchShortcutOfferState(
    snapshot,
    usePluginPanelsStore((state) => state.plugins)
  )
}

export type SearchShortcutRequestOutcome = SearchShortcutChoiceResult['outcome'] | 'error'

/** Module-level so components keep their try/catch out of React Compiler's reach. */
export async function requestSearchShortcutChoice(
  choice: SearchShortcutChoice
): Promise<SearchShortcutRequestOutcome> {
  try {
    return await appStoreActions.setSearchShortcutChoice(choice)
  } catch (error) {
    console.error('Failed to save Search shortcut choice:', error)
    return 'error'
  }
}
