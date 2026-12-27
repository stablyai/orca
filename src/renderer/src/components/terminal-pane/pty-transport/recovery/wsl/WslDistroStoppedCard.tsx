import { useTranslate } from '@/i18n/use-translate'
import { RemoteRuntimeRecoveryCard } from '../../remote-runtime/recovery/RemoteRuntimeRecoveryCard'

/** A pane whose WSL distro is stopped: nothing restarts it on its own; Start is the user's act. */
export function WslDistroStoppedCard({
  distro,
  unverifiable = false,
  startFailed = false,
  onStart,
  data
}: {
  distro: string
  /** The running read gave no answer: say so rather than claim the distro stopped. */
  unverifiable?: boolean
  startFailed?: boolean
  onStart: () => void
  data: Record<`data-${string}`, string>
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <RemoteRuntimeRecoveryCard
      icon="stopped"
      data={data}
      body={
        startFailed
          ? t(
              'components.native-chat.hostOutage.startFailedNext',
              'Check it in Settings → Remote Orca Servers.'
            )
          : undefined
      }
      title={
        startFailed
          ? t('components.native-chat.hostOutage.startFailedTitle', 'Couldn’t start {{distro}}', {
              distro
            })
          : unverifiable
            ? t(
                'components.native-chat.hostOutage.unverifiable',
                "Orca couldn't check whether {{distro}} is running",
                { distro }
              )
            : t('components.native-chat.hostOutage.stopped', '{{distro}} is stopped', {
                distro
              })
      }
      action={{
        label: t('components.native-chat.hostOutage.start', 'Start'),
        onClick: onStart
      }}
    />
  )
}
