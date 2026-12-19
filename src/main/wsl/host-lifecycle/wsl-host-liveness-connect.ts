/** How the WSL host connector hands a connect to liveness. */
import type { WslOrcadConnection } from '../orcad/wsl-orcad-connection-types'
import type { WslOrcadConnectIntent } from '../orcad/wsl-orcad-connection-status'
import { whileBackgroundFenced } from '../orcad/wsl-orcad-connect-stop-fence'

/**
 * A no-boot connect holds a stop fence through its arm, so a terminate heard (or a wsl.exe it
 * killed) after the deploy refuses the arm's reads and watch too (E9). A user connect holds none.
 */
export function connectWslHostLiveness(
  liveness: {
    connect(distro: string, options: WslOrcadConnectIntent): Promise<WslOrcadConnection>
  },
  distro: string,
  options: WslOrcadConnectIntent,
  noBoot: boolean
): Promise<WslOrcadConnection> {
  return noBoot
    ? whileBackgroundFenced(distro, () => liveness.connect(distro, options))
    : liveness.connect(distro, options)
}
