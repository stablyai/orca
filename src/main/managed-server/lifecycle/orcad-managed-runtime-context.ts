import { resolveEnvironment } from '../../../shared/remote-runtime/host-store/runtime-environment-store'
import { assertDeviceAllows } from '../../../shared/orca-profiles/managed-device-policy'
import {
  isOrcadUncountedTerminalsDeferral,
  ORCAD_UPDATE_TERMINALS_RUNNING_CODE
} from '../../../shared/remote-runtime/orcad-lifecycle/orcad-managed-runtime'
import {
  getOrcadSshDeployment,
  type KnownRuntimeEnvironment,
  type OrcadSshDeploymentLink
} from '../../../shared/remote-runtime/host-catalog/runtime-environments'
import { getManagedOrcadFenceEnvironmentId } from '../../../shared/remote-runtime/ssh/managed-orcad-ssh-owner'
import type { ServeReadiness } from '../../server/serve-readiness'
import { computeLocalOrcadBuildHash } from '../install/orcad-local-build-hash'

import type { OrcadHostTarget } from '../install/orcad-host-transport'
import type { OrcadActivationRecord } from '../activation/orcad-activation-record'
import {
  admitConfirmedIncumbent,
  admitOrcadRecordForIntent,
  type OrcadUpdateIntent
} from './orcad-managed-update-decision'
import {
  type OrcadTerminalCensus,
  UNVERIFIABLE_ORCAD_TERMINAL_CENSUS
} from '../../../shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'
import { probeActiveOrcadReadiness } from '../activation/orcad-active-readiness'
import { resolveOrcadRemoteContext, type OrcadRemoteContext } from '../install/orcad-remote-context'
import { ORCAD_INSTALL_MODEL } from '../install/remote-install-model'
import { computeRemoteInstallDir } from '../install/remote-versioned-install'
import {
  getSshConnectionManager,
  getSshTargetRegistryStore
} from '../../ssh/targets/ssh-target-registry'

const ORCAD_BIND_HOST = '127.0.0.1'

// Pinned slots must fail on absent markers rather than silently use host Node.
const MANAGED_ORCAD_LEGACY_NODE_PATH = ''

export function requireManagedOrcadInfrastructure() {
  assertDeviceAllows('disableRemoteControl')
  assertDeviceAllows('disableRemoteWorkspaces')
  assertDeviceAllows('disableSshHosts')
  const targetStore = requireManagedOrcadTargetStore()
  const connectionManager = getSshConnectionManager()
  if (!connectionManager) {
    throw new Error('SSH is unavailable on this client; this host’s Orca server is unverifiable.')
  }
  return { connectionManager, targetStore, claims: targetStore.getOrcadRuntimeClaims() }
}

export function requireManagedOrcadTargetStore() {
  const targetStore = getSshTargetRegistryStore()
  if (!targetStore) {
    throw new Error('SSH target state is unavailable; this host’s Orca server is unverifiable.')
  }
  return targetStore
}

export const WSL_HOST_SERVER_ACTION_MESSAGE =
  'Orca runs this server in a WSL distro for you. To stop it, remove the WSL host in Orca; to remove the host without contacting its distro, run `orca environment forget --environment <name> --yes`.'

export async function requireManagedOrcadEnvironment(
  userDataPath: string,
  selector: string
): Promise<{ environment: KnownRuntimeEnvironment; deployment: OrcadSshDeploymentLink }> {
  const environment = await resolveEnvironment(userDataPath, selector)
  const deployment = getOrcadSshDeployment(environment)
  // #49180: a WSL host's server is stopped by removing the host, not by these SSH actions.
  if (environment.orcadDeployment?.kind === 'wsl') {
    throw new Error(WSL_HOST_SERVER_ACTION_MESSAGE)
  }
  if (!deployment || environment.connectionDependency !== 'ssh-tunnel') {
    throw new Error('This server is not managed through an orcad SSH deployment.')
  }
  return { environment, deployment }
}

export async function resolveLinkedOrcadContext(
  environment: KnownRuntimeEnvironment,
  deployment: OrcadSshDeploymentLink,
  signal?: AbortSignal
): Promise<OrcadRemoteContext> {
  const { connectionManager, targetStore } = requireManagedOrcadInfrastructure()
  const target = targetStore.getTarget(deployment.sshTargetId)
  if (
    !target ||
    target.generation !== deployment.sshTargetGeneration ||
    getManagedOrcadFenceEnvironmentId(target) !== environment.id
  ) {
    throw new Error('The SSH registration for this host’s Orca server is no longer valid.')
  }
  const connection = await connectionManager.connect(target)
  return resolveOrcadRemoteContext(target, connection, signal)
}

export function managedOrcadSlot(
  context: OrcadRemoteContext<OrcadHostTarget>,
  port: number,
  signal?: AbortSignal
) {
  return {
    conn: context.connection,
    host: context.host,
    remoteHome: context.remoteHome,
    nodePath: MANAGED_ORCAD_LEGACY_NODE_PATH,
    userDataDir: context.userDataDir,
    bindHost: ORCAD_BIND_HOST,
    port,
    signal
  }
}

export function managedOrcadInstallDir(
  context: OrcadRemoteContext<OrcadHostTarget>,
  version: string
): string {
  return computeRemoteInstallDir(
    ORCAD_INSTALL_MODEL,
    context.remoteHome,
    version,
    context.host.pathFlavor
  )
}

/** Accept readiness only from the build this client holds. */
export function probeManagedOrcadReadiness(
  context: OrcadRemoteContext<OrcadHostTarget>,
  localOrcadDir: string,
  fullVersion: string,
  signal?: AbortSignal
): Promise<ServeReadiness> {
  return probeActiveOrcadReadiness(
    {
      conn: context.connection,
      host: context.host,
      remoteInstallDir: managedOrcadInstallDir(context, fullVersion),
      signal
    },
    { buildHash: computeLocalOrcadBuildHash(localOrcadDir), fullVersion }
  )
}

export function managedOrcadDeployPolicy(
  context: Pick<OrcadRemoteContext<OrcadHostTarget>, 'activationRecord'>,
  appVersion: string,
  intent: OrcadUpdateIntent,
  /** Update anyway's confirmed incumbent: a build activated since then is refused. */
  confirmed?: { incumbentVersion: string | null }
): {
  census: OrcadTerminalCensus
  recountCensus: () => Promise<OrcadTerminalCensus>
  releaseIncumbentAdmission: () => Promise<void>
  censusRecord: OrcadActivationRecord
  admitRecord: (record: OrcadActivationRecord, candidateVersion: string) => string | null
} {
  // Only the active daemon can count sessions; guessing zero risks restarting live terminals.
  const census: OrcadTerminalCensus = context.activationRecord.active
    ? UNVERIFIABLE_ORCAD_TERMINAL_CENSUS
    : { liveSessions: 0, startedSinceActivation: 0, daemonProtocolVersion: null }
  return {
    census,
    recountCensus: async () => census,
    releaseIncumbentAdmission: async () => {},
    censusRecord: context.activationRecord,
    // Only the fenced read can reject newer migrated state or rolled-back builds on this unlinked path.
    admitRecord: confirmed
      ? admitConfirmedIncumbent(
          admitOrcadRecordForIntent(intent, appVersion),
          confirmed.incumbentVersion
        )
      : admitOrcadRecordForIntent(intent, appVersion)
  }
}

// Force can override live terminal counts, and an answered uncounted census once the planner proves no daemon is running.
export function isForceableOrcadDeferral(deferral: { code: string; forceable?: true }): boolean {
  return (
    deferral.code === ORCAD_UPDATE_TERMINALS_RUNNING_CODE ||
    (deferral.forceable === true && isOrcadUncountedTerminalsDeferral(deferral.code))
  )
}
