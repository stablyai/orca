import { useMemo, useState } from 'react'
import { Pin } from 'lucide-react'
import { toast } from 'sonner'
import { DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui/dropdown-menu'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import {
  claudeAccountDefaultScopes,
  type ClaudeAccountDefaultScope
} from './native-chat-claude-account-scopes'

function scopeLabel(
  scope: ClaudeAccountDefaultScope,
  inheritedGroup: string | null,
  t: Translate
): string {
  if (scope.kind === 'group') {
    return t('components.native-chat.claudeAccountChip.groupScope', 'Group {{group}}', {
      group: scope.name
    })
  }
  if (scope.kind === 'folder') {
    return t('components.native-chat.claudeAccountChip.folderScope', 'Folder {{folder}}', {
      folder: scope.name
    })
  }
  if (scope.kind === 'worktree') {
    return t('components.native-chat.claudeAccountChip.worktreeScope', 'Workspace {{workspace}}', {
      workspace: scope.name
    })
  }
  return inheritedGroup
    ? t('components.native-chat.claudeAccountChip.projectOnlyScope', 'Only project {{project}}', {
        project: scope.name
      })
    : t('components.native-chat.claudeAccountChip.projectScope', 'Project {{project}}', {
        project: scope.name
      })
}

function scopeDetail(
  scope: ClaudeAccountDefaultScope,
  inheritedGroup: string | null,
  t: Translate
): string | null {
  if (scope.kind === 'group') {
    return t(
      'components.native-chat.claudeAccountChip.groupScopeDetail',
      'Its projects without an account of their own'
    )
  }
  if (scope.kind === 'folder') {
    return inheritedGroup
      ? t('components.native-chat.claudeAccountChip.folderScopeDetail', 'Overrides {{group}}', {
          group: inheritedGroup
        })
      : null
  }
  if (scope.kind === 'worktree') {
    return t('components.native-chat.claudeAccountChip.worktreeScopeDetail', 'Only this workspace')
  }
  return inheritedGroup
    ? t(
        'components.native-chat.claudeAccountChip.projectOnlyScopeDetail',
        '{{group}} keeps its account',
        {
          group: inheritedGroup
        }
      )
    : null
}

/** Turns the account this chat chose into the default of its project or group, through the same
 *  bindings Settings and the group menu write. Existing chats keep their own choice. */
export function NativeChatClaudeAccountDefaultItems({
  worktreeId,
  accountId,
  accountName
}: {
  worktreeId: string
  accountId: string
  accountName: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const repos = useAppStoreKey('repos')
  const projectGroups = useAppStoreKey('projectGroups')
  const folderWorkspaces = useAppStoreKey('folderWorkspaces')
  const worktreesByRepo = useAppStoreKey('worktreesByRepo')
  const [saving, setSaving] = useState(false)
  const scopes = useMemo(
    () =>
      claudeAccountDefaultScopes(
        { repos, projectGroups, folderWorkspaces, worktreesByRepo },
        worktreeId
      ),
    [repos, projectGroups, folderWorkspaces, worktreesByRepo, worktreeId]
  )
  if (scopes.length === 0) {
    return (
      <p className="px-2 py-1.5 text-2xs text-muted-foreground">
        {t(
          'components.native-chat.claudeAccountChip.noScopeDefault',
          'This workspace has no project or group default. Outside this chat it follows the selected account.'
        )}
      </p>
    )
  }
  const inheritedGroup = scopes.find((scope) => scope.kind === 'group' && scope.accountId)
  const folderDefault = scopes.find(
    (scope): scope is Extract<ClaudeAccountDefaultScope, { kind: 'folder' }> =>
      scope.kind === 'folder' && scope.accountId !== null
  )
  const worktreeDefault = scopes.find(
    (scope): scope is Extract<ClaudeAccountDefaultScope, { kind: 'worktree' }> =>
      scope.kind === 'worktree' && scope.accountId !== null
  )
  const save = async (scope: ClaudeAccountDefaultScope) => {
    setSaving(true)
    const binding = { kind: 'managed' as const, accountId }
    let saved = false
    try {
      saved =
        scope.kind === 'worktree'
          ? (
              await appStoreActions.updateWorktreeMeta(
                scope.worktreeId,
                { claudeAccount: binding },
                { executionHostId: 'local' }
              )
            ).ok
          : scope.kind === 'project'
            ? await appStoreActions.updateRepo(
                scope.repoId,
                { claudeAccount: binding },
                { hostId: 'local' }
              )
            : scope.kind === 'folder'
              ? await appStoreActions.updateFolderWorkspace(
                  scope.folderWorkspaceId,
                  { claudeAccount: binding },
                  { executionHostId: 'local' }
                )
              : await appStoreActions.updateProjectGroup(
                  scope.groupId,
                  { claudeAccount: binding },
                  { hostId: 'local' }
                )
    } catch {
      saved = false
    }
    setSaving(false)
    if (saved) {
      toast.success(
        t(
          'components.native-chat.claudeAccountChip.defaultSaved',
          '{{account}} is now the default for {{scope}}. New chats there start on it.',
          { account: accountName, scope: scope.name }
        )
      )
    } else {
      toast.error(
        t(
          'components.native-chat.claudeAccountChip.defaultSaveFailed',
          'Could not change the default account for {{scope}}. This chat keeps {{account}}.',
          { account: accountName, scope: scope.name }
        )
      )
    }
  }
  const offered = scopes.filter((scope) => scope.accountId !== accountId)
  if (offered.length === 0 && !folderDefault && !worktreeDefault) {
    return null
  }
  const clearFolderDefault = async () => {
    if (!folderDefault) {
      return
    }
    setSaving(true)
    const saved = await appStoreActions.updateFolderWorkspace(
      folderDefault.folderWorkspaceId,
      { claudeAccount: null },
      { executionHostId: 'local' }
    )
    setSaving(false)
    if (saved) {
      toast.success(
        t(
          'components.native-chat.claudeAccountChip.folderDefaultCleared',
          '{{folder}} now follows its group or selected account.',
          { folder: folderDefault.name }
        )
      )
    } else {
      toast.error(
        t(
          'components.native-chat.claudeAccountChip.folderDefaultClearFailed',
          'Could not remove the default for {{folder}}.',
          { folder: folderDefault.name }
        )
      )
    }
  }
  const clearWorktreeDefault = async () => {
    if (!worktreeDefault) {
      return
    }
    setSaving(true)
    const saved = (
      await appStoreActions.updateWorktreeMeta(
        worktreeDefault.worktreeId,
        { claudeAccount: null },
        { executionHostId: 'local' }
      )
    ).ok
    setSaving(false)
    if (saved) {
      toast.success(
        t(
          'components.native-chat.claudeAccountChip.worktreeDefaultCleared',
          '{{workspace}} now follows its project or group account.',
          { workspace: worktreeDefault.name }
        )
      )
    } else {
      toast.error(
        t(
          'components.native-chat.claudeAccountChip.worktreeDefaultClearFailed',
          'Could not remove the default for {{workspace}}.',
          { workspace: worktreeDefault.name }
        )
      )
    }
  }
  return (
    <>
      <DropdownMenuSeparator />
      <p className="px-2 pt-1.5 text-2xs text-muted-foreground">
        {t(
          'components.native-chat.claudeAccountChip.makeDefaultFor',
          'Make {{account}} the default for',
          {
            account: accountName
          }
        )}
      </p>
      {offered.map((scope) => {
        const detail = scopeDetail(scope, inheritedGroup?.name ?? null, t)
        return (
          <DropdownMenuItem
            key={`${scope.kind}:${scope.kind === 'project' ? scope.repoId : scope.kind === 'folder' ? scope.folderWorkspaceId : scope.kind === 'worktree' ? scope.worktreeId : scope.groupId}`}
            disabled={saving}
            className="items-start"
            onSelect={() => void save(scope)}
          >
            <Pin className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="truncate">{scopeLabel(scope, inheritedGroup?.name ?? null, t)}</span>
              {detail ? <span className="text-2xs text-muted-foreground">{detail}</span> : null}
            </span>
          </DropdownMenuItem>
        )
      })}
      {folderDefault ? (
        <DropdownMenuItem disabled={saving} onSelect={() => void clearFolderDefault()}>
          {t(
            'components.native-chat.claudeAccountChip.followInheritedDefault',
            'Use the group or selected account for {{folder}}',
            { folder: folderDefault.name }
          )}
        </DropdownMenuItem>
      ) : null}
      {worktreeDefault ? (
        <DropdownMenuItem disabled={saving} onSelect={() => void clearWorktreeDefault()}>
          {t(
            'components.native-chat.claudeAccountChip.followInheritedWorktreeDefault',
            'Use the project or group account for {{workspace}}',
            { workspace: worktreeDefault.name }
          )}
        </DropdownMenuItem>
      ) : null}
      <p className="px-2 py-1.5 text-2xs text-muted-foreground">
        {t(
          'components.native-chat.claudeAccountChip.defaultEffect',
          'New chats start on it; chats that follow the default switch at their next start. Chats with an account of their own keep it.'
        )}{' '}
        {t(
          'components.native-chat.claudeAccountChip.openTerminalsNote',
          'Terminals already open keep their account.'
        )}
      </p>
    </>
  )
}
