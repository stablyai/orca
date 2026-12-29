import { noteWslDistroWoken } from '../../../wsl/discovery/wsl-background-distro-gate'
import { releaseWslDistroWorkAfterAct } from '../../../wsl/discovery/wsl-distro-act-release'
import { noteWslDefaultDistroWoken } from '../../../wsl/discovery/wsl-default-distro-woken'
import { wslLocalPtyPresence } from '../../../agent-hooks/wsl-relay/wsl-local-pty-presence'
import { isWslTerminalSpawn } from '../../../pty/host-env/wsl-terminal-spawn'

/**
 * A local WSL terminal start is a user act on its distro: it wakes it, so background work held for
 * the distro may run. A reattach to a live session starts nothing, so it lifts no stop window: the
 * distro may be stopping under it (`wsl --terminate`), and work released then would boot it again.
 */
export function noteLocalWslTerminalSpawn(args: {
  ptyId: string
  wslDistro: string | null | undefined
  reattach: boolean
  /** When the start began: it proves the distro started only past a stop it began after. */
  spawnStartedAt: number
  connectionId: string | null | undefined
  shellOverride: string | undefined
  cwd: string | undefined
}): void {
  if (args.connectionId) {
    return
  }
  if (args.wslDistro) {
    if (!args.reattach) {
      noteWslDistroWoken(args.wslDistro, args.spawnStartedAt)
      releaseWslDistroWorkAfterAct(args.wslDistro, args.spawnStartedAt, 'terminal')
    }
    wslLocalPtyPresence.noteLive(args.ptyId, args.wslDistro)
  } else if (isWslTerminalSpawn(args.shellOverride, args.cwd)) {
    // A WSL shell whose distro the spawn didn't report runs in the default distro.
    wslLocalPtyPresence.noteLive(args.ptyId, null)
    if (!args.reattach) {
      void noteWslDefaultDistroWoken(args.spawnStartedAt)
        .then(
          (distro) =>
            distro && releaseWslDistroWorkAfterAct(distro, args.spawnStartedAt, 'terminal')
        )
        .catch(() => {})
    }
  }
}
