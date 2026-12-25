import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { useAppStore } from '@/store/index'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { fetchProviderAccountsSnapshot } from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'
import { getClaudeAccountLabel } from '@/lib/provider-accounts/claude-account-label'
import {
  findClaudeAccountMovePane,
  moveClaudePaneToAccount,
  readClaudePaneAccount
} from '@/lib/agent-session/accounts/claude/claude-pane-account-choice'
import { errorMessage } from '../../../../shared/errors/error-message'
import { isClaudePaneOnAccount } from '../../../../shared/agent-accounts/claude/claude-pane-account-folder'
import type { ClaudeRateLimitAccountsState } from '../../../../shared/agent-accounts/managed-account-types'
import type {
  ClaudeSessionAccount,
  ClaudeSessionMoveRefusal,
  ClaudeSessionTerminal
} from '../../../../shared/agent-accounts/claude/claude-session-move'
import {
  ClaudeAccountMoveSubmenuView,
  type ClaudeAccountMoveChoice,
  type ClaudeAccountMoveMenuKind
} from './ClaudeAccountMoveSubmenuView'

type LoadedAccounts = { accounts: ClaudeRateLimitAccountsState; session: ClaudeSessionAccount }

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
  const [loaded, setLoaded] = useState<LoadedAccounts | 'loading' | 'failed'>('loading')
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!pane || pane.blocked) {
      return
    }
    let live = true
    Promise.all([
      fetchProviderAccountsSnapshot({ kind: 'local' }),
      readClaudePaneAccount(pane.paneKey)
    ]).then(
      ([snapshot, session]) => {
        if (live) {
          setLoaded(
            snapshot.failedProviders?.includes('claude')
              ? 'failed'
              : { accounts: snapshot.claude, session }
          )
        }
      },
      (error: unknown) => {
        console.error('Failed to load Claude accounts for a terminal:', error)
        if (live) {
          setLoaded('failed')
        }
      }
    )
    return () => {
      live = false
    }
  }, [pane, attempt])
  if (!pane) {
    return null
  }
  const accounts = typeof loaded === 'object' ? loaded.accounts : null
  const folder = typeof loaded === 'object' ? (loaded.session.folder ?? undefined) : undefined
  const currentLabel =
    accounts && folder
      ? folder.kind === 'account'
        ? getClaudeAccountLabel(accounts, folder.accountId)
        : folder.kind === 'system-default'
          ? getClaudeAccountLabel(accounts, null)
          : t('components.agentSessionAccountMove.ownFolder', 'Own Claude folder')
      : null
  const sessionId = typeof loaded === 'object' ? loaded.session.sessionId : null
  const terminal = typeof loaded === 'object' ? loaded.session.terminal : null
  const choices: ClaudeAccountMoveChoice[] | 'loading' | 'failed' | 'no-session' =
    typeof loaded !== 'object'
      ? loaded
      : sessionId === null || terminal === null
        ? 'no-session'
        : [
            null,
            ...loaded.accounts.accounts.filter((account) => account.managedAuthRuntime !== 'wsl')
          ].map((account) => {
            const id = account?.id ?? null
            return {
              id,
              label: getClaudeAccountLabel(loaded.accounts, id),
              needsSignIn: account
                ? account.needsSignIn === true
                : loaded.session.systemDefaultNeedsSignIn,
              otherOrganization: loaded.session.otherOrganization.includes(id),
              current: Boolean(folder && isClaudePaneOnAccount(folder, id, loaded.accounts))
            }
          })
  return (
    <ClaudeAccountMoveSubmenuView
      menuKind={menuKind}
      separator={separator}
      disabled={pane.blocked !== null}
      currentLabel={currentLabel}
      choices={choices}
      onPick={(choice) => {
        if (sessionId !== null && terminal !== null) {
          void runClaudeAccountMove(t, {
            paneKey: pane.paneKey,
            sessionId,
            terminal,
            accountId: choice.id,
            label: choice.label
          })
        }
      }}
      onRetry={() => {
        setLoaded('loading')
        setAttempt((count) => count + 1)
      }}
    />
  )
}

type ClaudeAccountMoveRequest = {
  paneKey: string
  /** The conversation the menu opened on; Stop and move leaves a newer one in the pane alone. */
  sessionId: string
  /** The terminal the menu opened on; Stop and move leaves one that replaced it alone. */
  terminal: ClaudeSessionTerminal
  accountId: string | null
  label: string
}

async function runClaudeAccountMove(
  t: Translate,
  request: ClaudeAccountMoveRequest,
  stopWork = false
): Promise<void> {
  const { label } = request
  try {
    const result = await moveClaudePaneToAccount({ ...request, stopWork })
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
          "Moving it now stops Claude's work in this terminal."
        ),
        action: {
          label: t('components.agentSessionAccountMove.stopAndMove', 'Stop and move'),
          onClick: () => void runClaudeAccountMove(t, request, true)
        }
      })
      return
    }
    toast.error(t('components.agentSessionAccountMove.failed', 'Terminal was not moved'), {
      description: claudeAccountMoveRefusalText(t, result.reason)
    })
  } catch (error) {
    toast.error(t('components.agentSessionAccountMove.failed', 'Terminal was not moved'), {
      description: errorMessage(error)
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
    case 'session_changed':
      return t(
        'components.agentSessionAccountMove.sessionChanged',
        'This terminal restarted or now runs another conversation. Open the menu again to move it.'
      )
    case 'history_elsewhere':
      return t(
        'components.agentSessionAccountMove.historyElsewhere',
        'This conversation is saved in a Claude folder Orca does not manage, so another account cannot resume it.'
      )
    case 'history_unreachable':
      return t(
        'components.agentSessionAccountMove.historyUnreachable',
        "That account cannot see this conversation's history, so it cannot resume it."
      )
    case 'other_organization':
      return t(
        'components.agentSessionAccountMove.otherOrganization',
        'That account is in another organization, so Claude cannot resume this conversation there.'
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
        'Another restart or terminal is using this conversation. Try again in a moment, or stop Claude in that other terminal first.'
      )
    case 'other_program':
      return t(
        'components.agentSessionAccountMove.otherProgram',
        'Another program is running in this terminal. Quit it, then try again.'
      )
    case 'unsent_text':
      return t(
        'components.agentSessionAccountMove.unsentText',
        "This terminal's prompt has unsent text. Send or clear it, then try again."
      )
    case 'working':
    case 'restart_failed':
      return t(
        'components.agentSessionAccountMove.restartFailed',
        'The terminal could not restart. Start it again to resume the conversation.'
      )
  }
}
