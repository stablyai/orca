import { CopyTextButton } from '@/components/clipboard/CopyTextButton'
import { useTranslate } from '@/i18n/use-translate'
import { quotePosixShellUnlessPlain } from '#shared/shell/launch/shell-argument-quoting'

/** Source Control and terminals of the offline workspace itself are refused; its folder is reachable from others. */
export function WslDriveOfflineCommitHint({
  distro,
  path
}: {
  distro: string
  /** As the distro names it. */
  path: string
}): React.JSX.Element {
  const t = useTranslate()
  const command = `cd ${quotePosixShellUnlessPlain(path)}`
  return (
    <>
      <p>
        {t(
          'wslDriveWorktreeMove.offlineCommit.where',
          'This workspace is offline, so commit or stash from a terminal in {{distro}}, such as one in this project’s main workspace. Go to the folder there with:',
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
