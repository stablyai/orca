import { useEffect, useState } from 'react'
import { Check, UserRound } from 'lucide-react'
import { toast } from 'sonner'
import {
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger
} from '@/components/ui/context-menu'
import {
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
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

type MenuKind = 'context' | 'dropdown'

const MENU_PARTS = {
  context: {
    Sub: ContextMenuSub,
    SubTrigger: ContextMenuSubTrigger,
    SubContent: ContextMenuSubContent,
    Item: ContextMenuItem,
    Label: ContextMenuLabel,
    Separator: ContextMenuSeparator
  },
  dropdown: {
    Sub: DropdownMenuSub,
    SubTrigger: DropdownMenuSubTrigger,
    SubContent: DropdownMenuSubContent,
    Item: DropdownMenuItem,
    Label: DropdownMenuLabel,
    Separator: DropdownMenuSeparator
  }
} as const

/** "Claude account ▸": names the account a Claude terminal runs on and moves that terminal
 *  alone to another one, resuming its conversation. Renders nothing for other terminals. */
export function ClaudeAccountMoveSubmenu({
  menuKind,
  tabId,
  leafId,
  separator
}: {
  menuKind: MenuKind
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
  const { Sub, SubTrigger, SubContent, Item, Label, Separator } = MENU_PARTS[menuKind]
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
  const choices = accounts
    ? [
        { id: null, label: getClaudeAccountLabel(accounts, null), needsSignIn: false },
        ...accounts.accounts
          .filter((account) => account.managedAuthRuntime !== 'wsl')
          .map((account) => ({
            id: account.id,
            label: getClaudeAccountLabel(accounts, account.id),
            needsSignIn: account.needsSignIn === true
          }))
      ]
    : []

  return (
    <>
      {separator === 'before' ? <Separator /> : null}
      <Sub>
        <SubTrigger disabled={pane.blocked !== null}>
          <UserRound className="size-3.5 shrink-0" />
          <span className="min-w-0 flex-1 truncate">
            {t('components.agentSessionAccountMove.trigger', 'Claude account')}
          </span>
          {currentLabel ? (
            <span className="ml-3 max-w-40 truncate text-xs text-muted-foreground">
              {currentLabel}
            </span>
          ) : null}
        </SubTrigger>
        <SubContent className="max-w-80 min-w-56">
          <Label>
            {t(
              'components.agentSessionAccountMove.hint',
              'Restarts this terminal and resumes its conversation on the chosen account.'
            )}
          </Label>
          <Separator />
          {accounts === null ? (
            <Item disabled>
              {t('components.agentSessionAccountMove.loading', 'Loading accounts…')}
            </Item>
          ) : (
            choices.map((choice) => {
              const current = Boolean(folder && isClaudePaneOnAccount(folder, choice.id, accounts))
              return (
                <Item
                  key={choice.id ?? 'system-default'}
                  disabled={current || choice.needsSignIn}
                  onSelect={() => void runClaudeAccountMove(t, pane, choice.id, choice.label)}
                >
                  <span className="flex size-3.5 shrink-0 items-center justify-center">
                    {current ? <Check className="size-3.5" /> : null}
                  </span>
                  <span className="min-w-0 flex-1 truncate">{choice.label}</span>
                  {choice.needsSignIn ? (
                    <span className="ml-3 text-xs text-muted-foreground">
                      {t('components.agentSessionAccountMove.needsSignIn', 'Sign in first')}
                    </span>
                  ) : null}
                </Item>
              )
            })
          )}
        </SubContent>
      </Sub>
      {separator === 'after' ? <Separator /> : null}
    </>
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
