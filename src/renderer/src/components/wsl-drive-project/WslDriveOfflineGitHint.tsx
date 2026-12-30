import type { DistroWorktreeMoveBlocker } from '#shared/wsl-move/distro-worktree-move-types'
import { CopyTextButton } from '@/components/clipboard/CopyTextButton'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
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

/** Only its removal helps, and Remove from Orca leaves Git's record, which the check reads. */
const NEEDS_REMOVAL: ReadonlySet<BlockerKind> = new Set([
  'lfs',
  'content-filter',
  'sparse-checkout',
  'worktree-config'
])

/** Source Control and terminals of the offline workspace itself are refused; its folder is reachable from others. */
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
  const t = useTranslate()
  const isOffline = useAppStoreKey('wslBridgeOffline')
  const hint = isOffline ? hintFor(blocker.kind, distro, quotePosixShellUnlessPlain(path), t) : null
  return hint ? (
    <>
      <p>{hint.text}</p>
      <div className="flex items-start gap-1">
        <code className="min-w-0 rounded bg-muted px-1.5 py-1 font-mono text-[11px] text-foreground">
          {hint.command}
        </code>
        <CopyTextButton
          text={hint.command}
          label={t('wslMove.removalNotice.copyCommand', 'Copy command')}
        />
      </div>
    </>
  ) : null
}

function hintFor(
  kind: BlockerKind,
  distro: string,
  folder: string,
  t: Translate
): { text: string; command: string } | null {
  const button = t('wslMove.offline.remove', 'Remove from Orca…')
  if (NEEDS_GIT.has(kind)) {
    return {
      text: t(
        'wslDriveWorktreeMove.offlineGit.where',
        'This workspace is offline, so run Git from a terminal in {{distro}}, such as one in this project’s main workspace. Go to the folder there with:',
        { distro }
      ),
      command: `cd ${folder}`
    }
  }
  if (NEEDS_REMOVAL.has(kind)) {
    return {
      text: t(
        'wslDriveWorktreeMove.offlineGit.remove',
        '“{{button}}” isn’t enough while this workspace is offline, because Git keeps its record. Run this from a terminal in {{distro}}, such as one in this project’s main workspace. It deletes the folder with its ignored files, and refuses if there are uncommitted changes:',
        { distro, button }
      ),
      // Without the setting, `status.showUntrackedFiles=no` lets it delete new files too.
      command: `git -C ${folder} -c status.showUntrackedFiles=normal worktree remove .`
    }
  }
  // Git refuses a plain remove here. The forced one loses work, so it isn't offered to copy.
  return kind === 'submodules'
    ? {
        text: t(
          'wslDriveWorktreeMove.offlineGit.removeSubmodules',
          '“{{button}}” isn’t enough while this workspace is offline, because Git keeps its record. First commit and push what you want to keep, also inside its submodules. If they are checked out, Git removes the workspace only with “git worktree remove --force .”, which deletes everything in the folder that isn’t committed and pushed, including ignored files and stashes in the submodules. Run it from a terminal in {{distro}}, such as one in this project’s main workspace. Go to the folder there with:',
          { distro, button }
        ),
        command: `cd ${folder}`
      }
    : null
}
