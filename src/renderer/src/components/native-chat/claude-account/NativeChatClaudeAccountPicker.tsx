import { createContext, useContext } from 'react'
import { ChevronDown, CircleUser } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getWslDistroFromPath } from '@/runtime/hosts/preflight/local-preflight-context'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { CLAUDE_CHAT_ACCOUNT_SYSTEM } from '../../../../../shared/agent-accounts/claude/claude-chat-account'
import { getRepoIdFromWorktreeId, splitWorktreeId } from '../../../../../shared/worktree/id'

/** The worktree of a Claude chat on this computer that has not started: its composer offers the
 *  account choice. Saved accounts are this desktop's own, so a remote host's chat offers none. */
export const NewClaudeChat = createContext<string | null>(null)

export function newClaudeChat(
  notStarted: boolean,
  pane: { agent: string; target: { kind: string } },
  worktreeId: string | null | undefined
): string | null {
  return notStarted && pane.agent === 'claude' && pane.target.kind === 'local'
    ? (worktreeId ?? null)
    : null
}

const FOLLOW_SELECTION = ''

/** Which saved Claude account this project's new chats start on; a chat keeps the one it starts on. */
export function NativeChatClaudeAccountPicker(): React.JSX.Element | null {
  const t = useTranslate()
  const worktreeId = useContext(NewClaudeChat)
  const repoId = worktreeId ? getRepoIdFromWorktreeId(worktreeId) : null
  const accounts = useAppStoreKey('settings', (settings) => settings?.claudeManagedAccounts)
  const stored = useAppStoreKey('settings', (settings) =>
    repoId ? settings?.claudeAccountByProject?.[repoId] : undefined
  )
  const local = useAppStoreKey('repos', (repos) => {
    const repo = repos.find((entry) => entry.id === repoId)
    return (
      repo !== undefined &&
      getRepoExecutionHostId(repo) === 'local' &&
      getWslDistroFromPath(splitWorktreeId(worktreeId ?? '')?.worktreePath ?? repo.path) === null
    )
  })
  const saved = accounts?.filter((account) => account.managedAuthRuntime !== 'wsl') ?? []
  if (!repoId || !local || (saved.length === 0 && !stored)) {
    return null
  }
  const selected = t('components.native-chat.claudeAccount.followSelection', 'Selected account')
  const systemDefault = t('auto.components.status.bar.StatusBar.c676918adc', 'System default')
  const account = saved.find((entry) => entry.id === stored)
  const missing = Boolean(stored) && stored !== CLAUDE_CHAT_ACCOUNT_SYSTEM && !account
  const shown = missing
    ? t('components.native-chat.claudeAccount.removed', 'Account removed')
    : (account?.email ?? (stored === CLAUDE_CHAT_ACCOUNT_SYSTEM ? systemDefault : selected))
  const choose = (value: string): void => {
    const rest = Object.fromEntries(
      Object.entries(useAppStore.getState().settings?.claudeAccountByProject ?? {}).filter(
        ([id]) => id !== repoId
      )
    )
    void appStoreActions.updateSettings({
      claudeAccountByProject: value === FOLLOW_SELECTION ? rest : { ...rest, [repoId]: value }
    })
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant={missing ? 'ghost-destructive' : 'ghost'}
          size="xs"
          data-claude-account-picker=""
          className="max-w-44 min-w-0 shrink"
          aria-label={t(
            'components.native-chat.claudeAccount.trigger',
            'Claude account for new chats in this project: {{account}}. Change',
            { account: shown }
          )}
          title={t(
            'components.native-chat.claudeAccount.title',
            'Claude account for new chats in this project: {{account}}',
            { account: shown }
          )}
        >
          <CircleUser className="size-3.5 shrink-0" aria-hidden />
          <span className="min-w-0 truncate">{shown}</span>
          <ChevronDown className="size-3 shrink-0" aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" side="top" className="w-72">
        <DropdownMenuLabel>
          {t(
            'components.native-chat.claudeAccount.menuTitle',
            'Claude account for new chats in this project'
          )}
        </DropdownMenuLabel>
        <DropdownMenuRadioGroup value={stored ?? FOLLOW_SELECTION} onValueChange={choose}>
          <DropdownMenuRadioItem value={FOLLOW_SELECTION}>{selected}</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value={CLAUDE_CHAT_ACCOUNT_SYSTEM}>
            {systemDefault}
          </DropdownMenuRadioItem>
          {saved.map((entry) => (
            <DropdownMenuRadioItem key={entry.id} value={entry.id}>
              <span className="min-w-0 flex-1 truncate">{entry.email}</span>
              {entry.organizationName ? (
                <span className="shrink-0 text-2xs text-muted-foreground">
                  {entry.organizationName}
                </span>
              ) : null}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <p className="px-2 py-1.5 text-2xs text-muted-foreground">
          {missing
            ? t(
                'components.native-chat.claudeAccount.removedHint',
                "This project's account was removed from Orca. New chats will not start until you choose another."
              )
            : t(
                'components.native-chat.claudeAccount.hint',
                'A chat keeps the account it starts on, whatever account is selected later.'
              )}
        </p>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
