import { ChevronDown, MessageSquarePlus, Settings2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { useShallow } from '@/store/shallow'
import { appStoreActions } from '@/store/actions'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { ClaudeIcon } from '@/components/status-bar/accounts/provider-icons'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import {
  claudeAccountName,
  hostClaudeAccounts
} from '@/components/settings/repository/claude-account/claude-account-binding-options'
import {
  claudeAccountLabel,
  NativeChatClaudeAccountLabel,
  type ClaudeAccountNames
} from './NativeChatClaudeAccountLabel'
import {
  claudeChatDefaultAccount,
  type ClaudeChatDefaultAccount
} from './native-chat-claude-account-default'
import type { NativeChatClaudeChatAccountControl } from './use-native-chat-claude-chat-account'
import { openNewClaudeChatOnAccount } from './native-chat-claude-account-new-chat'
import { NativeChatClaudeAccountDefaultItems } from './NativeChatClaudeAccountDefaultItems'
import { NativeChatClaudeAccountUsage } from './NativeChatClaudeAccountUsage'
import { normalizeUsagePercentageDisplay } from '../../../../../../shared/agent-usage/display/usage-percentage-display'

const DEFAULT_VALUE = '__default__'
const ACCOUNT_PREFIX = 'account:'

function defaultItemLabel(fallback: ClaudeChatDefaultAccount, account: string, t: Translate) {
  switch (fallback.source.kind) {
    case 'project':
      return t(
        'components.native-chat.claudeAccountChip.projectDefault',
        'Project default ({{account}})',
        {
          account
        }
      )
    case 'folder':
      return t(
        'components.native-chat.claudeAccountChip.folderDefault',
        'Folder default ({{account}})',
        { account }
      )
    case 'worktree':
      return t(
        'components.native-chat.claudeAccountChip.worktreeDefault',
        'Workspace default ({{account}})',
        { account }
      )
    case 'group':
      return t(
        'components.native-chat.claudeAccountChip.groupDefault',
        '{{group}} default ({{account}})',
        { group: fallback.source.groupName, account }
      )
    case 'selection':
      return t(
        'components.native-chat.claudeAccountChip.selectionDefault',
        'Selected account ({{account}})',
        { account }
      )
  }
}

function sourceCaption(chosen: boolean, fallback: ClaudeChatDefaultAccount, t: Translate): string {
  if (chosen) {
    return t('components.native-chat.claudeAccountChip.sourceChat', 'Chosen for this chat')
  }
  switch (fallback.source.kind) {
    case 'project':
      return t('components.native-chat.claudeAccountChip.sourceProject', 'From this project')
    case 'folder':
      return t('components.native-chat.claudeAccountChip.sourceFolder', 'From this folder')
    case 'worktree':
      return t('components.native-chat.claudeAccountChip.sourceWorktree', 'From this workspace')
    case 'group':
      return t('components.native-chat.claudeAccountChip.sourceGroup', 'From {{group}}', {
        group: fallback.source.groupName
      })
    case 'selection':
      return t('components.native-chat.claudeAccountChip.sourceSelection', 'Selected account')
  }
}

/** The Claude account this chat runs on, always in view beside the workspace, and where the host
 *  lets this chat take an account of its own, the menu that picks it. Only for chats on this
 *  computer: a paired server's account ids name its own accounts, not these. */
export function NativeChatClaudeAccountChip({
  accountId,
  local,
  control,
  worktreeId,
  repoId,
  textClassName
}: {
  /** The account the chat last ran or was created on: undefined unknown, null System default. */
  accountId: string | null | undefined
  local: boolean
  control: NativeChatClaudeChatAccountControl | undefined
  /** The chat's workspace on this computer, whose project or group may name a default. */
  worktreeId: string | undefined
  repoId: string | undefined
  textClassName: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const settings = useAppStoreKey('settings')
  const usageDisplay = normalizeUsagePercentageDisplay(useAppStoreKey('usagePercentageDisplay'))
  const fallback = useAppStoreFields(
    ['repos', 'projectGroups', 'folderWorkspaces', 'worktreesByRepo', 'settings'],
    useShallow((state) => {
      const resolved = worktreeId
        ? claudeChatDefaultAccount(
            {
              repos: state.repos,
              projectGroups: state.projectGroups,
              folderWorkspaces: selectFolderWorkspaces(state),
              worktreesByRepo: selectWorktreesByRepo(state),
              settings: state.settings
            },
            worktreeId
          )
        : null
      return {
        accountId: resolved?.accountId,
        kind: resolved?.source.kind,
        groupName:
          resolved?.source.kind === 'group'
            ? resolved.source.groupName
            : resolved?.source.kind === 'folder'
              ? resolved.source.folderName
              : resolved?.source.kind === 'worktree'
                ? resolved.source.worktreeName
                : undefined
      }
    })
  )
  if (!local || (accountId === undefined && !control)) {
    return null
  }
  const names: ClaudeAccountNames = {
    accounts: hostClaudeAccounts(settings),
    names: settings?.managedAccountDisplayNames
  }
  if (!control || fallback.kind === undefined) {
    return (
      <NativeChatClaudeAccountLabel accountId={accountId ?? null} textClassName={textClassName} />
    )
  }
  const fallbackAccount: ClaudeChatDefaultAccount = {
    accountId: fallback.accountId ?? null,
    source:
      fallback.kind === 'group'
        ? { kind: 'group', groupName: fallback.groupName ?? '' }
        : fallback.kind === 'folder'
          ? { kind: 'folder', folderName: fallback.groupName ?? '' }
          : fallback.kind === 'worktree'
            ? { kind: 'worktree', worktreeName: fallback.groupName ?? '' }
            : { kind: fallback.kind }
  }
  const effective = control.chosen ?? fallbackAccount.accountId
  const shown = claudeAccountLabel(effective, names, t)
  const caption = sourceCaption(control.chosen !== null, fallbackAccount, t)
  const chosenRemoved =
    control.chosen !== null && !names.accounts.some((account) => account.id === control.chosen)
  // Separate history keeps a conversation in its own account, so it resumes nowhere else.
  const historyOf = (id: string | null) =>
    id !== null && names.accounts.some((account) => account.id === id && account.historyIsolated)
  const movable = (id: string | null) =>
    !control.hasConversation ||
    id === (accountId ?? null) ||
    (!historyOf(id) && !historyOf(accountId ?? null))
  const nextStart =
    !control.beforeCreate && accountId !== undefined && (accountId ?? null) !== effective
  const running = claudeAccountLabel(accountId ?? null, names, t)
  const note = chosenRemoved
    ? t(
        'components.native-chat.claudeAccountChip.removedNote',
        'This chat’s account was removed. Pick another account or the default.'
      )
    : control.hasConversation && historyOf(accountId ?? null)
      ? t(
          'components.native-chat.claudeAccountChip.separateHistoryNote',
          '{{running}} keeps its history separately, so this chat continues only there. Start a new chat to use another account.',
          { running }
        )
      : nextStart
        ? t(
            'components.native-chat.claudeAccountChip.nextMessageNote',
            'Runs on {{running}} now. The change applies from your next message.',
            { running }
          )
        : t(
            'components.native-chat.claudeAccountChip.scopeNote',
            'Picking an account here changes only this chat. Project and group defaults stay the same.'
          )
  const pick = (value: string) => {
    const next = value === DEFAULT_VALUE ? null : value.slice(ACCOUNT_PREFIX.length)
    if (next !== control.chosen) {
      void control.pick(next)
    }
  }
  const openProjectSettings = repoId
    ? () => {
        appStoreActions.openSettingsTarget({ pane: 'repo', repoId })
        appStoreActions.openSettingsPage()
      }
    : null
  // Why the effective account: one this chat follows can become a default as well as one it chose.
  const effectiveAccount = names.accounts.find((account) => account.id === effective)
  const runningId = accountId ?? null
  return (
    <DropdownMenu
      onOpenChange={(open) => {
        // Why: other accounts' usage is read on demand, as the status bar switcher does.
        if (open) {
          void appStoreActions.fetchInactiveClaudeAccountUsage()
        }
      }}
    >
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          data-native-chat-claude-account=""
          className="h-5.5 min-w-0 max-w-56 shrink justify-start"
          aria-label={t(
            'components.native-chat.claudeAccountChip.chipLabel',
            'Claude account for this chat: {{account}}. Change',
            { account: shown }
          )}
          title={`${shown} · ${caption}`}
        >
          <ClaudeIcon size={12} className="shrink-0" />
          <span className={textClassName}>{shown}</span>
          <ChevronDown className="size-3 shrink-0" aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" side="top" className="w-80">
        <DropdownMenuLabel>
          {t('components.native-chat.claudeAccountChip.menuTitle', 'Claude account for this chat')}
        </DropdownMenuLabel>
        <p className="-mt-1 px-2 pb-1.5 text-2xs text-muted-foreground">
          {t(
            'components.native-chat.claudeAccountChip.usingFromHost',
            '{{account}} · {{source}} · this computer',
            { account: shown, source: caption }
          )}
        </p>
        <DropdownMenuRadioGroup
          value={control.chosen === null ? DEFAULT_VALUE : `${ACCOUNT_PREFIX}${control.chosen}`}
          onValueChange={pick}
        >
          <DropdownMenuRadioItem
            value={DEFAULT_VALUE}
            disabled={!movable(fallbackAccount.accountId)}
          >
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="truncate">
                {defaultItemLabel(
                  fallbackAccount,
                  claudeAccountLabel(fallbackAccount.accountId, names, t),
                  t
                )}
              </span>
              {fallbackAccount.accountId &&
              names.accounts.some((account) => account.id === fallbackAccount.accountId) ? (
                <NativeChatClaudeAccountUsage
                  accountId={fallbackAccount.accountId}
                  accountName={claudeAccountLabel(fallbackAccount.accountId, names, t)}
                />
              ) : null}
            </span>
          </DropdownMenuRadioItem>
          {chosenRemoved && control.chosen ? (
            <DropdownMenuRadioItem value={`${ACCOUNT_PREFIX}${control.chosen}`} disabled>
              <span className="min-w-0 flex-1 truncate">
                {claudeAccountLabel(control.chosen, names, t)}
              </span>
            </DropdownMenuRadioItem>
          ) : null}
          {names.accounts.map((account) => (
            <DropdownMenuRadioItem
              key={account.id}
              value={`${ACCOUNT_PREFIX}${account.id}`}
              disabled={!movable(account.id)}
            >
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="flex min-w-0 items-baseline gap-2">
                  <span className="min-w-0 flex-1 truncate">
                    {claudeAccountName(account, names.names)}
                  </span>
                  {account.id === runningId && !control.beforeCreate ? (
                    <span className="shrink-0 text-2xs text-muted-foreground">
                      {t('components.native-chat.claudeAccountChip.runningNow', 'Running now')}
                    </span>
                  ) : null}
                  {control.hasConversation && account.historyIsolated ? (
                    <span className="shrink-0 text-2xs text-muted-foreground">
                      {t(
                        'components.native-chat.claudeAccountChip.separateHistory',
                        'Separate history'
                      )}
                    </span>
                  ) : null}
                </span>
                <NativeChatClaudeAccountUsage
                  accountId={account.id}
                  accountName={claudeAccountName(account, names.names)}
                />
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <p className="px-2 py-1.5 text-2xs text-muted-foreground">
          {usageDisplay === 'used'
            ? t(
                'components.native-chat.claudeAccountChip.usageLegendUsed',
                'Usage per account on this computer, as % used. Not a guarantee an account is free.'
              )
            : t(
                'components.native-chat.claudeAccountChip.usageLegendLeft',
                'Usage per account on this computer, as % left. Not a guarantee an account is free.'
              )}
        </p>
        <DropdownMenuSeparator />
        <p className="px-2 py-1.5 text-2xs text-muted-foreground">{note}</p>
        {worktreeId && effectiveAccount ? (
          <NativeChatClaudeAccountDefaultItems
            worktreeId={worktreeId}
            accountId={effectiveAccount.id}
            accountName={claudeAccountName(effectiveAccount, names.names)}
          />
        ) : null}
        {(worktreeId && names.accounts.length > 0) || openProjectSettings ? (
          <DropdownMenuSeparator />
        ) : null}
        {worktreeId && names.accounts.length > 0 ? (
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <MessageSquarePlus className="size-3.5" aria-hidden />
              {t('components.native-chat.claudeAccountChip.newChatOn', 'New chat on…')}
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent scrollable>
              {names.accounts.map((account) => (
                <DropdownMenuItem
                  key={account.id}
                  onSelect={() => openNewClaudeChatOnAccount(worktreeId, account.id)}
                >
                  <span className="min-w-0 flex-1 truncate">
                    {claudeAccountName(account, names.names)}
                  </span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        ) : null}
        {openProjectSettings ? (
          <DropdownMenuItem onSelect={openProjectSettings}>
            <Settings2 className="size-3.5" aria-hidden />
            {t(
              'components.native-chat.claudeAccountChip.projectSettings',
              'Manage accounts and defaults…'
            )}
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
