import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import { useLiveTabTitlesVersion } from '@/store/keyed-subscriptions/use-keyed-store-hooks'
import { readLiveTerminalTabTitle } from '@/store/keyed-subscriptions/live-tab-title-store'
import { resolveTerminalTabTitle } from '../../../../../../shared/workspace-layout/tab-groups/tab-title-resolution'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../../shared/worktree/types'

/**
 * With Hide Git details on, a git workspace card is named by what runs in it, never by its branch or
 * worktree name: the main worktree shows the project, any other shows its active terminal's title
 * (plus a +N count for the rest). Returns null when the setting is off or the workspace is a folder.
 */
export function useWorktreeCardTerminalTitle(
  worktree: Pick<Worktree, 'id' | 'isMainWorktree'>,
  repo: Pick<Repo, 'displayName'> | undefined,
  enabled: boolean
): string | null {
  const t = useTranslate()
  const tabs = useAppStore((s) => (enabled ? s.tabsByWorktree[worktree.id] : undefined))
  const activeTabId = useAppStore((s) => (enabled ? s.activeTabIdByWorktree[worktree.id] : null))
  const generatedTitlesEnabled = useAppStoreKey(
    'settings',
    (settings) => settings?.tabAutoGenerateTitle === true
  )
  // Why: a live-only title update never changes `tabs`, so the card re-reads when the live store ticks.
  useLiveTabTitlesVersion(enabled)
  if (!enabled || worktree.id.startsWith('folder:')) {
    return null
  }
  if (worktree.isMainWorktree) {
    return repo?.displayName ?? null
  }
  if (!tabs || tabs.length === 0) {
    return t('workspace.card.noTerminals', 'No terminals')
  }
  const lead = tabs.find((tab) => tab.id === activeTabId) ?? tabs[0]
  const title = resolveTerminalTabTitle(
    { ...lead, title: readLiveTerminalTabTitle(lead.id, lead.title) },
    generatedTitlesEnabled,
    lead.title
  )
  return tabs.length > 1 ? `${title} +${tabs.length - 1}` : title
}
