import type { DistroWorktreeMoveBlocker } from '#shared/wsl-move/distro-worktree-move-types'
import { CopyTextButton } from '@/components/clipboard/CopyTextButton'
import { useOfflineWorkspaceHostWayOut } from '@/components/wsl-move/distro-offline/use-offline-workspace-host-way-out'
import { useTranslate } from '@/i18n/use-translate'
import { quotePosixShellUnlessPlain } from '#shared/shell/launch/shell-argument-quoting'

type BlockerKind = DistroWorktreeMoveBlocker['kind']

/** What the user can only solve with Git in the workspace's folder. */
const NEEDS_GIT: ReadonlySet<BlockerKind> = new Set([
  'uncommitted-changes',
  'operation-in-progress',
  'unsaved-commits',
  'locked',
  'worktree-inside'
])

/** What no Git command solves without deleting the workspace. */
const STAYS_IN_DISTRO: ReadonlySet<BlockerKind> = new Set([
  'submodules',
  'lfs',
  'content-filter',
  'sparse-checkout',
  'worktree-config'
])

/** How to go on with a workspace that can't move, while its own Source Control and terminals are refused. */
export function WslDriveOfflineGitHint({
  blocker,
  distro,
  path
}: {
  blocker: DistroWorktreeMoveBlocker
  distro: string
  /** As the distro names it. */
  path: string
}): React.JSX.Element | null {
  if (NEEDS_GIT.has(blocker.kind)) {
    return <GitElsewhere distro={distro} path={path} />
  }
  return STAYS_IN_DISTRO.has(blocker.kind) ? <KeepOnHost distro={distro} path={path} /> : null
}

function GitElsewhere({ distro, path }: { distro: string; path: string }): React.JSX.Element {
  const t = useTranslate()
  const command = `cd ${quotePosixShellUnlessPlain(path)}`
  return (
    <>
      <p>
        {t(
          'wslDriveWorktreeMove.offlineGit.where',
          'This workspace is offline, so run Git from a terminal in {{distro}}, such as one in this project’s main workspace. Go to the folder there with:',
          { distro }
        )}
      </p>
      <div className="flex items-start gap-1">
        <code className="min-w-0 rounded bg-muted px-1.5 py-1 font-mono text-[11px] text-foreground">
          {command}
        </code>
        <CopyTextButton
          text={command}
          label={t('wslMove.removalNotice.copyCommand', 'Copy command')}
        />
      </div>
    </>
  )
}

/** Names the workspace's own button only while its strip shows it; else what has to happen first. */
function KeepOnHost({ distro, path }: { distro: string; path: string }): React.JSX.Element | null {
  const t = useTranslate()
  const { wayOutHint, wayOutActions } = useOfflineWorkspaceHostWayOut(distro, path)
  const add = wayOutActions.find(({ id }) => id === 'add')
  const text = add
    ? t(
        'wslDriveWorktreeMove.offlineGit.keepWorking',
        'You can keep working in it on the {{distro}} host: open this workspace and choose “{{button}}”. That deletes nothing. Its tabs and chats stay with the old entry.',
        { distro, button: add.label }
      )
    : wayOutHint
  return text ? <p>{text}</p> : null
}
