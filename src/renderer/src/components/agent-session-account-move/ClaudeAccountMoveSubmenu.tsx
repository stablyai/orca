import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { useAppStore } from '@/store/index'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { fetchProviderAccountsSnapshot } from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'
import { getClaudeAccountLabel } from '@/lib/provider-accounts/claude-account-label'
import {
  findClaudeAccountMovePane,
  moveClaudePaneToAccount,
  resolveClaudeAccountMovePaneFolder,
  type ClaudeAccountMovePane
} from '@/lib/agent-session/accounts/claude/claude-pane-account-choice'
import { isClaudePaneOnAccount } from '../../../../shared/agent-accounts/claude/claude-pane-account-folder'
import type { ClaudeRateLimitAccountsState } from '../../../../shared/agent-accounts/managed-account-types'
import type { ClaudeSessionMoveRefusal } from '../../../../shared/agent-accounts/claude/claude-session-move'
import {
  ClaudeAccountMoveSubmenuView,
  type ClaudeAccountMoveChoice,
  type ClaudeAccountMoveMenuKind
} from './ClaudeAccountMoveSubmenuView'

/** "Claude account ▸": names the account a Claude terminal runs on and moves that terminal
 *  alone to another one, resuming its conversation. Renders nothing for other terminals. */
export function ClaudeAccountMoveSubmenu({
  menuKind,
  tabId,
  leafId,
  separator
}: {
  menuKind: ClaudeAccountMoveMenuKind
  tabId: string
  /** The pane; omitted for a tab, whose active Claude pane is meant. */
  leafId?: string | null
  /** A separator before or after the submenu, shown only with it. */
  separator?: 'before' | 'after'
}): React.JSX.Element | null {
  const t = useTranslate()
  const [pane] = useState(() => findClaudeAccountMovePane(useAppStore.getState(), tabId, leafId))
  const [accounts, setAccounts] = useState<ClaudeRateLimitAccountsState | null>(null)
  const savedAccounts = useAppStore((state) => state.settings?.claudeManagedAccounts)
  useEffect(() => {
    if (!pane || pane.blocked) {
      return
    }
    let live = true
    fetchProviderAccountsSnapshot({ kind: 'local' }).then(
      (snapshot) => {
        if (live && !snapshot.failedProviders?.includes('claude')) {
          setAccounts(snapshot.claude)
        }
      },
      (error: unknown) => console.error('Failed to load Claude accounts for a terminal:', error)
    )
    return () => {
      live = false
    }
  }, [pane])
  if (!pane) {
    return null
  }
  const folder = accounts
    ? resolveClaudeAccountMovePaneFolder(savedAccounts ?? [], pane, accounts)
    : undefined
  const currentLabel =
    accounts && folder
      ? folder.kind === 'account'
        ? getClaudeAccountLabel(accounts, folder.accountId)
        : folder.kind === 'system-default'
          ? getClaudeAccountLabel(accounts, null)
          : t('components.agentSessionAccountMove.ownFolder', 'Own Claude folder')
      : null
  const choices: ClaudeAccountMoveChoice[] | null = accounts
    ? [null, ...accounts.accounts.filter((account) => account.managedAuthRuntime !== 'wsl')].map(
        (account) => {
          const id = account?.id ?? null
          return {
            id,
            label: getClaudeAccountLabel(accounts, id),
            needsSignIn: account?.needsSignIn === true,
            current: Boolean(folder && isClaudePaneOnAccount(folder, id, accounts))
          }
        }
      )
    : null
  return (
    <ClaudeAccountMoveSubmenuView
      menuKind={menuKind}
      separator={separator}
      disabled={pane.blocked !== null}
      currentLabel={currentLabel}
      choices={choices}
      onPick={(choice) => void runClaudeAccountMove(t, pane, choice.id, choice.label)}
    />
  )
}

async function runClaudeAccountMove(
  t: Translate,
  pane: ClaudeAccountMovePane,
  accountId: string | null,
  label: string,
  stopWork = false
): Promise<void> {
  try {
    const result = await moveClaudePaneToAccount({ paneKey: pane.paneKey, accountId, stopWork })
    if (result.ok) {
      toast.success(
        t('components.agentSessionAccountMove.moved', 'Terminal moved to {{account}}', {
          account: label
        })
      )
      return
    }
    if (result.reason === 'working') {
      toast(t('components.agentSessionAccountMove.working', 'Claude is working in this terminal'), {
        description: t(
          'components.agentSessionAccountMove.workingDescription',
          'Moving it now stops the current turn.'
        ),
        action: {
          label: t('components.agentSessionAccountMove.stopAndMove', 'Stop and move'),
          onClick: () => void runClaudeAccountMove(t, pane, accountId, label, true)
        }
      })
      return
    }
    toast.error(t('components.agentSessionAccountMove.failed', 'Terminal was not moved'), {
      description: claudeAccountMoveRefusalText(t, result.reason)
    })
  } catch (error) {
    toast.error(t('components.agentSessionAccountMove.failed', 'Terminal was not moved'), {
      description: error instanceof Error ? error.message : String(error)
    })
  }
}

function claudeAccountMoveRefusalText(t: Translate, reason: ClaudeSessionMoveRefusal): string {
  switch (reason) {
    case 'not_found':
      return t('components.agentSessionAccountMove.notFound', 'The terminal is no longer open.')
    case 'not_supported':
      return t(
        'components.agentSessionAccountMove.notSupported',
        'SSH, WSL and Claude Agent Teams terminals keep their own login.'
      )
    case 'no_session':
      return t(
        'components.agentSessionAccountMove.noSession',
        'Orca does not know which conversation this terminal runs.'
      )
    case 'already_there':
      return t(
        'components.agentSessionAccountMove.alreadyThere',
        'The conversation already runs on that account.'
      )
    case 'account_unavailable':
      return t(
        'components.agentSessionAccountMove.accountUnavailable',
        'That account cannot run terminals on this computer.'
      )
    case 'needs_sign_in':
      return t('components.agentSessionAccountMove.signInFirst', 'Sign in to that account first.')
    case 'busy':
      return t(
        'components.agentSessionAccountMove.busy',
        'Another restart or terminal holds this conversation. Try again in a moment.'
      )
    case 'working':
    case 'restart_failed':
      return t(
        'components.agentSessionAccountMove.restartFailed',
        'The terminal could not restart. Start it again to resume the conversation.'
      )
  }
}
