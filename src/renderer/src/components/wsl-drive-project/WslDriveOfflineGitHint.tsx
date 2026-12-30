import type { DistroWorktreeMoveBlocker } from '#shared/wsl-move/distro-worktree-move-types'
import { CopyTextButton } from '@/components/clipboard/CopyTextButton'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { quotePosixShellUnlessPlain } from '#shared/shell/launch/shell-argument-quoting'

/** What the user can only solve with Git in the workspace's folder. */
const NEEDS_GIT: ReadonlySet<DistroWorktreeMoveBlocker['kind']> = new Set([
  'uncommitted-changes',
  'operation-in-progress',
  'unsaved-commits',
  'locked',
  'worktree-inside'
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
  if (!isOffline || !NEEDS_GIT.has(blocker.kind)) {
    return null
  }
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
