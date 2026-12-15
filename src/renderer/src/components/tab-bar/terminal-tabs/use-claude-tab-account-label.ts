import { useCallback, useRef, useState } from 'react'
import {
  isTerminalLeafId,
  makePaneKey
} from '../../../../../shared/workspace-layout/stable-pane-id'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import type { ClaudeManagedAccountSummary } from '../../../../../shared/agent-accounts/managed-account-types'
import { claudeTabAccountLabel, pinnedClaudeTabAccountId } from '@/lib/claude-tab-account-label'
import { claudeAccountsTargetForRepo, findLaunchRepo } from '@/lib/claude-launch-account'
import { fetchProviderAccountsSnapshot } from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'
import {
  CLAUDE_PINNING_SUPPORT_FIELDS,
  claudeAccountPinningUnsupportedReasonInState
} from '@/components/settings/repository-claude-account'
import { useAppStoreFields, useAppStoreKey } from '../../../store/use-app-store-keys'

/**
 * The pinned Claude account's email for a terminal tab's hover card, or null when the tab shows
 * no label (unpinned, sentinel, unknown id, or an SSH or WSL repo). The account roster is fetched lazily
 * on the first hover, not on every render, since the tab strip re-renders often.
 */
export function useClaudeTabAccountLabel(tab: Pick<TerminalTab, 'id' | 'worktreeId'>): {
  label: string | null
  pinned: boolean
  onTooltipOpenChange: (open: boolean) => void
} {
  const paneKey = useAppStoreKey('terminalLayoutsByTabId', (layouts) => {
    const leafId = layouts?.[tab.id]?.activeLeafId
    return leafId && isTerminalLeafId(leafId) ? makePaneKey(tab.id, leafId) : null
  })
  const statusAccountId = useAppStoreKey('agentStatusByPaneKey', (statuses) =>
    paneKey ? statuses?.get(paneKey)?.claudeAccountId : undefined
  )
  const launchConfig = useAppStoreKey('agentLaunchConfigByPaneKey', (configs) =>
    paneKey ? configs?.[paneKey]?.launchConfig : undefined
  )
  const repo = useAppStoreFields(['repos', 'worktreesByRepo'], (s) =>
    findLaunchRepo(s, { worktreeId: tab.worktreeId })
  )
  const pinningUnsupported = useAppStoreFields(CLAUDE_PINNING_SUPPORT_FIELDS, (s) =>
    repo ? claudeAccountPinningUnsupportedReasonInState(s, repo) !== null : false
  )

  const [accounts, setAccounts] = useState<ClaudeManagedAccountSummary[]>([])
  const fetchedRef = useRef(false)

  const onTooltipOpenChange = useCallback(
    (open: boolean) => {
      if (!open || fetchedRef.current) {
        return
      }
      fetchedRef.current = true
      fetchProviderAccountsSnapshot(claudeAccountsTargetForRepo(repo))
        .then((snapshot) => setAccounts(snapshot.claude.accounts))
        .catch(() => {
          fetchedRef.current = false
        })
    },
    [repo]
  )

  const source = { statusAccountId, launchConfig }
  return {
    label: claudeTabAccountLabel(source, accounts, { pinningUnsupported }),
    pinned: pinnedClaudeTabAccountId(source, { pinningUnsupported }) !== null,
    onTooltipOpenChange
  }
}
