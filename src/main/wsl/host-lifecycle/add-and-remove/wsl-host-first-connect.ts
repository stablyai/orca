/** Before Add persists its record, removal/disable/startup cannot find the connection or detached holder. Every unsuccessful Add must release both here. */
import { errorMessage } from '#shared/errors/error-message'
import type { WslHostAddResult } from '#shared/remote-runtime/wsl-hosts/wsl-host-types'
import { OrcadHostUnsupportedError } from '../../../orcad/diagnostics/orcad-host-unavailable'
import type { WslHostConnector } from '../connecting/wsl-host-connector-contract'
import {
  WslDistroNotRunningError,
  WslDistroStoppedInSetUpError,
  WslDistroUnverifiableConnectError,
  WslOrcadLaunchDeferredError
} from '../../orcad/connection/wsl-orcad-connection-errors'
import { noteWslHostSetupError } from '../setup-failures/wsl-host-setup-failures'
import type { WslOrcadConnectIntent } from '../../orcad/connection/wsl-orcad-connection-status'
import {
  offersSetAsideLeftovers,
  WslSetAsideRefusedError
} from '../../orcad/wsl-orcad-set-aside-leftovers'
import {
  WslDistroNotRegisteredError,
  WslDistroVersion1Error,
  wslUnsupportedDistroFixMessage
} from '../../discovery/wsl-distro-unsupported'
import { confirmWslDistroRunsPastDeath } from '../../orcad/wsl-orcad-background-death-check'
import { WslOrcadUnrecordedInstanceError } from '../../orcad/wsl-orcad-instance-adoption'
import { isSshExecTimeout } from '../../../ssh/remote-exec/remote-exec-command'
import { failedStepOf } from '../wsl-host-failure-note'
import {
  askAgainAfterSleep,
  wslHostFailureReason,
  wslHostFailureDetails
} from '../setup-failures/wsl-host-failure-reason'
import { wslHostAddRefusal } from './wsl-host-add-admission'
import { wslHostCommandErrors, wslHostQuotedCommand } from './wsl-host-quoted-command'
import { nodeDownloadBlockedMirror } from '../../../managed-server/install/node-runtime/node-download-blocked'
import { sshFailureChain } from '../../../managed-server/install/orcad-remote-context'
import { RemoteInstallOutOfSpaceError } from '../../../managed-server/install/upload/remote-install-out-of-space'
import { RemoteNodeRuntimeSelfTestError } from '../../../managed-server/install/node-runtime/orcad-remote-node-runtime-report'
import type { WslOrcadConnection } from '../../orcad/connection/wsl-orcad-connection-types'

type WslHostAddRefusal = Extract<WslHostAddResult, { ok: false }>
const NODE_DOWNLOAD_REFUSAL = {
  unset: 'nodeDownload',
  tried: 'nodeDownloadMirrorTried',
  unsupported: 'nodeDownloadNoMirror'
} as const

type AddConnector = Pick<WslHostConnector, 'connect' | 'disconnect' | 'releaseHolder'>

/** What a no-boot step of an Add found instead of a running distro; null for any other error. */
export function wslHostAddNotStartedRefusal(
  error: unknown,
  distro: string
): WslHostAddRefusal | null {
  if (error instanceof WslDistroStoppedInSetUpError) {
    return wslHostAddRefusal('distro-stopped', 'distroStoppedInSetUp', { distro })
  }
  if (error instanceof WslDistroNotRunningError) {
    return wslHostAddRefusal('distro-stopped', 'distroStopped', { distro })
  }
  return error instanceof WslDistroUnverifiableConnectError
    ? {
        ...wslHostAddRefusal('failed', 'distroUnverifiable', { distro }),
        failureReason: 'wsl_not_ready'
      }
    : null
}

/**
 * The user never reads a raw command of their Add. A distro stopped under one fails it like any
 * other, so ask WSL first. Null for an error without a command, or with words of its own.
 */
export async function wslHostAddCommandRefusal(
  error: unknown,
  distro: string
): Promise<WslHostAddRefusal | null> {
  if (wslHostCommandErrors(error).length === 0) {
    return null
  }
  const state = await confirmWslDistroRunsPastDeath(distro, performance.now(), {
    retryUnverifiable: true
  }).catch(() => 'unverifiable' as const)
  const failureDetail = errorMessage(error)
  // Only a stop says more than an error with words of its own.
  const quoted = wslHostQuotedCommand(error)
  if (state !== 'stopped' && !quoted) {
    return null
  }
  console.warn(`[wsl] Adding ${distro} failed (distro ${state}):`, failureDetail)
  if (state === 'running') {
    const code = isSshExecTimeout(quoted) ? 'setUpCommandUnanswered' : 'setUpCommandFailed'
    return {
      ...wslHostAddRefusal('failed', code, { distro }),
      failureReason: wslHostFailureReason(error),
      ...failedStepOf(error),
      ...wslHostFailureDetails(error),
      ...(offersSetAsideLeftovers(error) ? { leftoverServerFiles: true } : {}),
      failureDetail
    }
  }
  return state === 'stopped'
    ? wslHostAddNotStartedRefusal(new WslDistroStoppedInSetUpError(distro), distro)
    : {
        ...wslHostAddRefusal('failed', 'distroUnverifiable', { distro }),
        failureReason: 'wsl_not_ready',
        failureDetail
      }
}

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
    const connect = (more: WslOrcadConnectIntent = {}) =>
      connector.connect(distro, {
        ...options,
        ...(options.noBoot ? {} : { endOnStop: true }),
        ...more
      })
    // The user agreed once to set the old server's files aside.
    const once = options.noBoot || options.setAsideLeftovers
    connection = await (once ? connect() : askAgainAfterSleep(connect))
  } catch (error) {
    // Before the abandon, which lets the distro stop.
    const stillWanted = (): boolean => lateRefusal() === null
    void noteWslHostSetupError(distro, error, { adding: true, stillWanted })
    const typed = typedConnectRefusal(error, distro)
    // A deferral can quote the command that failed too.
    const own = typed && typed.kind !== 'deferred'
    const command = own || options.noBoot ? null : await wslHostAddCommandRefusal(error, distro)
    await abandonWslHostAdd(connector, distro)
    if (typed) {
      return command ? withCommandText(typed, command) : typed
    }
    const kind = connectFailureKind(error)
    // Only a stop says more than a distro that answered that it can't run Orca.
    if (command && (command.kind === 'distro-stopped' || kind === 'failed')) {
      return command
    }
    return {
      ok: false,
      kind,
      message: wslUnsupportedDistroFixMessage(error) ?? errorMessage(error),
      failureReason: wslHostFailureReason(error),
      ...failedStepOf(error),
      ...wslHostFailureDetails(error),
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

/** The deferral stays one, in words that quote no command; a stop replaces it. */
function withCommandText(
  deferral: WslHostAddRefusal,
  command: WslHostAddRefusal
): WslHostAddRefusal {
  const { message, errorCode, errorParams, failureDetail } = command
  return command.kind === 'distro-stopped'
    ? command
    : { ...deferral, message, errorCode, errorParams, failureDetail }
}

/** A distro Orca can't run in reads apart from a connect that may work on retry. */
function connectFailureKind(error: unknown): WslHostAddRefusal['kind'] {
  return error instanceof OrcadHostUnsupportedError ||
    error instanceof RemoteNodeRuntimeSelfTestError
    ? 'unsupported-distro'
    : 'failed'
}

/** A connect failure with a sentence of its own, whatever the distro does now. */
function typedConnectRefusal(error: unknown, distro: string): WslHostAddRefusal | null {
  const notStarted = wslHostAddNotStartedRefusal(error, distro)
  if (notStarted) {
    return notStarted
  }
  if (
    error instanceof WslSetAsideRefusedError ||
    error instanceof WslOrcadUnrecordedInstanceError
  ) {
    const { text, code, params } = error.coded
    return {
      ok: false,
      kind: 'failed',
      message: text,
      errorCode: code,
      errorParams: params,
      failureReason: 'leftover_server',
      ...failedStepOf(error),
      ...(offersSetAsideLeftovers(error) ? { leftoverServerFiles: true } : {})
    }
  }
  if (error instanceof WslOrcadLaunchDeferredError) {
    return {
      ok: false,
      kind: 'deferred',
      message: error.launch.reason,
      ...failedStepOf(error),
      ...(offersSetAsideLeftovers(error) ? { leftoverServerFiles: true } : {})
    }
  }
  if (error instanceof WslDistroVersion1Error) {
    return wslHostAddRefusal('unsupported-wsl1', 'wsl1', { distro: error.distro })
  }
  if (error instanceof WslDistroNotRegisteredError) {
    return wslHostAddRefusal('unsupported-distro', 'notRegistered', { distro: error.distro })
  }
  const mirror = nodeDownloadBlockedMirror(error)
  if (mirror) {
    return {
      ...wslHostAddRefusal('failed', NODE_DOWNLOAD_REFUSAL[mirror], { distro }),
      failureReason: 'node_download',
      ...failedStepOf(error),
      failureDetail: errorMessage(error)
    }
  }
  if (sshFailureChain(error).some((node) => node instanceof RemoteInstallOutOfSpaceError)) {
    return {
      ...wslHostAddRefusal('failed', 'diskFull', { distro }),
      failureReason: 'disk',
      ...failedStepOf(error),
      failureDetail: errorMessage(error)
    }
  }
  return null
}
