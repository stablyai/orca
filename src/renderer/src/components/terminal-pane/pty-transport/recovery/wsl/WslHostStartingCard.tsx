import { useTranslate } from '@/i18n/use-translate'
import { RemoteRuntimeRecoveryCard } from '../../remote-runtime/recovery/RemoteRuntimeRecoveryCard'

/** In place of the stopped card after Start, until the pane's terminal takes keys. */
export function WslHostStartingCard({ distro }: { distro: string }): React.JSX.Element {
  const t = useTranslate()
  return (
    <RemoteRuntimeRecoveryCard
      icon="retrying"
      data={{ 'data-terminal-wsl-host-starting': distro }}
      title={t('fileExplorer.root.startingDistro', 'Starting {{distro}}…', { distro })}
    />
  )
}
