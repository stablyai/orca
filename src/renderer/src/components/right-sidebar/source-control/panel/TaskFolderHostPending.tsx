import { useTranslate } from '@/i18n/use-translate'
import { useWslHostReadOutage } from '../../../wsl-host-stopped/use-stopped-wsl-host'
import { WslHostStoppedNotice } from '../../../wsl-host-stopped/WslHostStoppedNotice'

/** While a host's support is unknown: its stopped-distro notice, as single-repo shows, or a neutral check. */
export function TaskFolderHostPending({
  worktreeId,
  hostLabel
}: {
  worktreeId: string
  hostLabel: string | null
}): React.JSX.Element {
  const t = useTranslate()
  const outage = useWslHostReadOutage(worktreeId)
  if (outage) {
    return (
      <WslHostStoppedNotice
        environmentId={outage.environmentId}
        distro={outage.distro}
        connecting={outage.connecting}
        className="py-6 text-xs"
      />
    )
  }
  return (
    <div className="flex items-center justify-center h-full text-xs text-muted-foreground px-4 text-center">
      {t('sourceControl.multiRepo.checkingHost', 'Checking {{host}}…', {
        host: hostLabel ?? t('gitGraph.thisHost', 'this host')
      })}
    </div>
  )
}
