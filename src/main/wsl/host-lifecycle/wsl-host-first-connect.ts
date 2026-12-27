/** Before Add persists its record, removal/disable/startup cannot find the connection or detached holder. Every unsuccessful Add must release both here. */
import { errorMessage } from '../../../shared/errors/error-message'
import type { WslHostAddResult } from '../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import { OrcadHostUnsupportedError } from '../../orcad/diagnostics/orcad-host-unavailable'
import type { WslHostConnector } from './wsl-host-connector-contract'
import {
  WslOrcadConnectionSupersededError,
  WslOrcadLaunchDeferredError
} from '../orcad/wsl-orcad-connection-errors'
import { noteWslHostSetupError } from './wsl-host-setup-failures'
import type { WslOrcadConnectIntent } from '../orcad/wsl-orcad-connection-status'
import {
  offersSetAsideLeftovers,
  WslSetAsideRefusedError
} from '../orcad/wsl-orcad-set-aside-leftovers'
import {
  WslDistroNotRegisteredError,
  WslDistroVersion1Error,
  wslUnsupportedDistroFixMessage
} from '../discovery/wsl-distro-unsupported'
import { wslHostAddNotStartedRefusal, wslHostAddRefusal } from './wsl-host-add-admission'
import { RemoteNodeRuntimeSelfTestError } from '../../managed-server/install/orcad-remote-node-runtime-report'
import type { WslOrcadConnection } from '../orcad/wsl-orcad-connection-types'

type WslHostAddRefusal = Extract<WslHostAddResult, { ok: false }>
type AddConnector = Pick<WslHostConnector, 'connect' | 'disconnect' | 'releaseHolder'>

export async function abandonWslHostAdd(connector: AddConnector, distro: string): Promise<void> {
  await connector.disconnect(distro).catch(() => {})
  await connector.releaseHolder(distro).catch(() => {})
}

/** `lateRefusal` is re-read once the connect lands: the setting can change while it runs. */
export async function connectForWslHostAdd(
  connector: AddConnector,
  distro: string,
  lateRefusal: () => WslHostAddRefusal | null,
  options: Pick<WslOrcadConnectIntent, 'setAsideLeftovers' | 'noBoot'> = {}
): Promise<{ connection: WslOrcadConnection } | WslHostAddRefusal> {
  let connection: WslOrcadConnection
  try {
    connection = await connector.connect(distro, options)
  } catch (error) {
    // Before the abandon, which lets the distro stop.
    void noteWslHostSetupError(distro, error, () => lateRefusal() === null)
    await abandonWslHostAdd(connector, distro)
    const notStarted = wslHostAddNotStartedRefusal(error, distro)
    if (notStarted) {
      return notStarted
    }
    if (error instanceof WslSetAsideRefusedError) {
      const { text, code, params } = error.coded
      return {
        ok: false,
        kind: 'failed',
        message: text,
        errorCode: code,
        errorParams: params,
        leftoverServerFiles: true
      }
    }
    if (error instanceof WslOrcadLaunchDeferredError) {
      return {
        ok: false,
        kind: 'deferred',
        message: error.launch.reason,
        ...(offersSetAsideLeftovers(error) ? { leftoverServerFiles: true } : {})
      }
    }
    if (error instanceof WslDistroVersion1Error) {
      return wslHostAddRefusal('unsupported-wsl1', 'wsl1', { distro: error.distro })
    }
    if (error instanceof WslDistroNotRegisteredError) {
      return wslHostAddRefusal('unsupported-distro', 'notRegistered', { distro: error.distro })
    }
    return {
      ok: false,
      kind: connectFailureKind(error),
      message: wslUnsupportedDistroFixMessage(error) ?? errorMessage(error),
      ...(error instanceof WslOrcadConnectionSupersededError ? { closed: true } : {}),
      ...(offersSetAsideLeftovers(error) ? { leftoverServerFiles: true } : {})
    }
  }
  const refusal = lateRefusal()
  if (refusal) {
    await abandonWslHostAdd(connector, distro)
    return refusal
  }
  return { connection }
}

/** A distro Orca can't run in reads apart from a connect that may work on retry. */
function connectFailureKind(error: unknown): WslHostAddRefusal['kind'] {
  return error instanceof OrcadHostUnsupportedError ||
    error instanceof RemoteNodeRuntimeSelfTestError
    ? 'unsupported-distro'
    : 'failed'
}
