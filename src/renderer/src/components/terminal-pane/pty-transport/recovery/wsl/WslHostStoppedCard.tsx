import { startWslHostAndReloadProjects } from '@/runtime/hosts/wsl/wsl-host-user-start'
import { WslDistroStoppedCard } from './WslDistroStoppedCard'

/**
 * In place of "Reconnecting…" on a pane whose WSL distro stopped: retries never boot it, so
 * only the user's Start brings the terminal back.
 */
export function WslHostStoppedCard({
  environmentId,
  distro,
  startFailed,
  onStart,
  onStarted
}: {
  environmentId: string
  distro: string
  startFailed: boolean
  onStart: () => void
  onStarted: () => void
}): React.JSX.Element {
  return (
    <WslDistroStoppedCard
      distro={distro}
      startFailed={startFailed}
      data={{ 'data-terminal-wsl-host-stopped': environmentId }}
      onStart={() => {
        onStart()
        void startWslHostAndReloadProjects(environmentId, { fromPaneCard: true }).then(
          (started) => {
            if (started) {
              onStarted()
            }
          }
        )
      }}
    />
  )
}
