/** Admit, refuse duplicate orcad ownership, connect (possibly booting), then persist the environment and WSL record. */
import { errorMessage } from '#shared/errors/error-message'
import { addWslHostEnvironment } from '#shared/remote-runtime/host-store/runtime-environment-wsl-host-store'
import {
  pinnableWslLinuxUser,
  type WslHostDeploymentRecord
} from '#shared/remote-runtime/host-store/wsl-host-deployment-store'
import {
  wslHostEnvironmentLabel,
  type WslHostAddResult
} from '#shared/remote-runtime/wsl-hosts/wsl-host-types'
import {
  admitWslHostDistro,
  wslHostAddRefusal,
  wslHostNewWorkRefusal
} from './wsl-host-add-admission'
import { askAgainAfterSleep, wslHostFailureReason } from '../setup-failures/wsl-host-failure-reason'
import {
  abandonWslHostAdd,
  connectForWslHostAdd,
  wslHostAddCommandRefusal
} from './wsl-host-first-connect'
import { noteWslHostSetupError } from '../setup-failures/wsl-host-setup-failures'
import type {
  WslHostConnector,
  WslHostServiceDependencies
} from '../connecting/wsl-host-connector-contract'
import { wslHostSshManagedRefusal } from './wsl-host-ssh-orcad-conflict'
import type { WslOrcadConnection } from '../../orcad/connection/wsl-orcad-connection-types'
import { defaultWslOrcadEnvironmentId } from '../../orcad/wsl-orcad-deploy'
import { readdPendingWslHost } from './wsl-host-removal'
import type { WslHostDistroCandidate } from '../wsl-host-distro-list'

export type WslHostAddRequest = {
  distro: string
  startIfStopped?: boolean
  setAsideLeftovers?: boolean
  /** Orca's own Add: a distro that stopped since the list was read is never started again. */
  noBoot?: true
}

/** What registration reads from and reports to the service that owns the hosts. */
export type WslHostRegistrationContext = {
  deps: WslHostServiceDependencies
  /** Throws when this computer has no WSL connector; read at each use, as the service does. */
  wsl: () => WslHostConnector
  /** Bumped each time the experiment is turned off; an add that spans a bump ends without a host. */
  disableGeneration: () => number
  recordForDistro: (
    distro: string
  ) => WslHostDeploymentRecord | null | Promise<WslHostDeploymentRecord | null>
  recordForEnvironment: (
    environmentId: string
  ) => WslHostDeploymentRecord | null | Promise<WslHostDeploymentRecord | null>
  setReady: (record: WslHostDeploymentRecord, connection: WslOrcadConnection) => void
}

export async function registerWslHost(
  context: WslHostRegistrationContext,
  args: WslHostAddRequest
): Promise<WslHostAddResult> {
  const refusal = wslHostNewWorkRefusal(context.deps)
  if (refusal) {
    return refusal
  }
  const generation = context.disableGeneration()
  const candidates = await context.wsl().listDistros()
  const registered = new Set(
    (
      await Promise.all(
        candidates.map(async ({ name }) => ((await context.recordForDistro(name)) ? name : null))
      )
    ).filter((name): name is string => name !== null)
  )
  const admission = admitWslHostDistro({
    requested: args.distro,
    candidates,
    alreadyAdded: (name) => registered.has(name),
    startIfStopped: args.startIfStopped === true
  })
  if (!('distro' in admission)) {
    return admission
  }
  const { distro } = admission
  const userDataPath = context.deps.userDataPath()
  const lateRefusal = () =>
    generation === context.disableGeneration()
      ? wslHostNewWorkRefusal(context.deps)
      : wslHostAddRefusal('disabled', 'turnedOff')
  const started = await startColdDistroForAdd(context, distro, () => lateRefusal() === null)
  if (started) {
    return started
  }
  const noBoot = args.noBoot === true
  const sharing = await wslHostSshManagedRefusal(
    distro.name,
    userDataPath,
    (name) =>
      noBoot
        ? context.wsl().readOrcadPublicKey(name, true)
        : askAgainAfterSleep((attempt) => context.wsl().readOrcadPublicKey(name, attempt.noBoot)),
    noBoot ? undefined : wslHostAddCommandRefusal
  )
  if (sharing) {
    await abandonWslHostAdd(context.wsl(), distro.name)
    return sharing
  }
  const environmentId = defaultWslOrcadEnvironmentId(distro.name)
  const connected = await connectForWslHostAdd(
    context.wsl(),
    distro.name,
    lateRefusal,
    // Strict: the request crossed from the renderer.
    { ...(args.setAsideLeftovers === true ? { setAsideLeftovers: true } : {}), noBoot }
  )
  if (!('connection' in connected)) {
    return connected
  }
  const { connection } = connected
  try {
    await addWslHostEnvironment(userDataPath, {
      id: environmentId,
      name: wslHostEnvironmentLabel(distro.name),
      pairingCode: connection.pairingOffer,
      record: {
        kind: 'wsl',
        distro: distro.name,
        distroId: distro.id,
        localPort: connection.localPort,
        remotePort: connection.remotePort,
        ...pinnedUser(connection)
      }
    })
  } catch (error) {
    void noteWslHostSetupError(distro.name, error, { adding: true })
    await abandonWslHostAdd(context.wsl(), distro.name)
    return { ok: false, kind: 'failed', message: errorMessage(error) }
  }
  const record = await context.recordForEnvironment(environmentId)
  if (record) {
    context.setReady(record, connection)
  }
  context.deps.ready(environmentId, distro.name)
  return { ok: true, environmentId }
}

/**
 * A stopped or unconfirmed distro boots under the holder's boot deadline before any in-distro
 * read: the key read's 30 s exec timeout would otherwise spend itself on a cold boot.
 */
async function startColdDistroForAdd(
  context: Pick<WslHostRegistrationContext, 'deps' | 'wsl'>,
  distro: { name: string; state: WslHostDistroCandidate['state'] },
  stillWanted: () => boolean
): Promise<Extract<WslHostAddResult, { ok: false }> | null> {
  if (distro.state === 'running') {
    return null
  }
  const connector = context.wsl()
  context.deps.publishAddProgress?.(distro.name, {
    state: 'connecting',
    addStage: 'starting-distro'
  })
  try {
    await connector.startForAdd(distro.name)
    return null
  } catch (error) {
    void noteWslHostSetupError(distro.name, error, { adding: true, stillWanted })
    await abandonWslHostAdd(connector, distro.name)
    const reason = wslHostFailureReason(error)
    return {
      ok: false,
      kind: 'failed',
      message: errorMessage(error),
      failureReason: reason === 'other' ? 'distro_start' : reason
    }
  }
}

/** The account the Add's server runs as, pinned so a later default-user change keeps it (#49180). */
function pinnedUser(connection: WslOrcadConnection): { linuxUser?: string } {
  const linuxUser = pinnableWslLinuxUser(connection.linuxUser)
  return linuxUser ? { linuxUser } : {}
}

/** An Add of a distro whose Remove didn't finish keeps that host (withdrawing the Remove) instead. */
export async function addOrKeepWslHost(
  context: WslHostRegistrationContext & { keep: (environmentId: string) => Promise<void> },
  args: WslHostAddRequest
): Promise<WslHostAddResult> {
  const unfinishedRemoval = await context.recordForDistro(args.distro)
  if (unfinishedRemoval?.pendingStop) {
    const { environmentId } = unfinishedRemoval
    return readdPendingWslHost(args, {
      listDistros: () => context.wsl().listDistros(),
      keep: () => context.keep(environmentId),
      environmentId
    })
  }
  return registerWslHost(context, args)
}
