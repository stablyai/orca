import { getAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import type { RuntimeRpcClientActivity } from '../../../runtime/rpc/server/runtime-rpc'
import type { OrcadIdleExitEvidence } from './orcad-idle-exit-monitor'
import {
  activationFenceExists,
  createOrcadIdleProbes,
  installOrcadManagedIdleExit,
  resolveOrcadManagedIdleExit,
  type OrcadManagedIdleExitConfig,
  type OrcadManagedIdleExitPorts
} from './orcad-managed-idle-exit'
import type { OrcadDaemonRetirement } from '../../daemon/orcad-daemon-retirement'
import { recoverDaemonAfterCancelledIdleStop } from '../../daemon/orcad-idle-stop-daemon-recovery'
import {
  consumeOrcadIdleStopRecord,
  discardOrcadIdleStopRecord,
  writeOrcadIdleStopRecord
} from './orcad-idle-stop-record'
import type { OrcadShutdownTrigger } from '../orcad-lifecycle'
import {
  idleStopMayReleaseWslHolder,
  requestOrcadWslHolderRelease,
  withdrawOrcadWslHolderRelease
} from '../../instance-lock/orcad-wsl-holder-release'
import type { OrcadIdleStopRecord } from '../../../../shared/remote-runtime/orcad-lifecycle/orcad-idle-exit'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'

let requestIdleShutdown: OrcadShutdownTrigger | null = null

/** Signal handling binds later; the quiet period must outlast the startup gap. */
export function bindOrcadIdleShutdown(request: OrcadShutdownTrigger): void {
  requestIdleShutdown = request
}

type OrcadIdleExitRuntimePorts = {
  rpc: { readClientActivity(): RuntimeRpcClientActivity; fenceForIdleStop(): void }
  agentStates: () => readonly { state: string }[]
  hasStagedMigration: () => boolean
  automationsBusy: () => boolean
  emulatorsBusy: () => Promise<boolean>
  /** Stop the monitor before recording signal-driven shutdown. */
  registerCleanup: (cleanup: () => void) => void
}

/** Under the startup lock, consume previous idle-stop evidence before this run can overwrite it. */
export function beginOrcadIdleExit(userDataPath: string): {
  previousIdleStop: OrcadIdleStopRecord | null | undefined
  start: (ports: OrcadIdleExitRuntimePorts) => Promise<void>
} {
  withdrawOrcadWslHolderRelease(userDataPath)
  const config = resolveOrcadManagedIdleExit(process.env)
  if (!config) {
    return { previousIdleStop: undefined, start: async () => {} }
  }
  const previousIdleStop = consumeOrcadIdleStopRecord(userDataPath)
  if (previousIdleStop) {
    console.error(`[orcad] the previous run stopped idle at ${previousIdleStop.stoppedAt}`)
  }
  const version = getAppEnvironment().getVersion()
  return {
    previousIdleStop,
    start: (ports) => startOrcadManagedIdleExit({ ...ports, config, userDataPath, version })
  }
}

export async function createOrcadIdleTerminalPorts(): Promise<
  Pick<OrcadManagedIdleExitPorts, 'listTerminals' | 'hasDaemon'>
> {
  const { getLocalPtyProvider } = await import('../../../ipc/pty/provider/registry')
  const { DaemonPtyAdapter } = await import('../../../daemon/providers/adapter/daemon-pty-adapter')
  const { readDaemonProviderLifecycle } =
    await import('../../../daemon/providers/lifecycle/daemon-provider-state')
  const { tracksProviderRelayOwnership } =
    await import('../../../provider-relay/provider-relay-ownership')
  const exited = new WeakMap<readonly unknown[], () => boolean>()
  return {
    listTerminals: async () => {
      const view = await readDaemonProviderLifecycle()
      if (view.kind === 'uncertainty') {
        throw new Error('Terminal daemon state is unverifiable')
      }
      const processes =
        view.kind === 'exited'
          ? []
          : view.kind === 'never-installed'
            ? await getLocalPtyProvider().listProcesses()
            : tracksProviderRelayOwnership() && view.provider instanceof DaemonPtyAdapter
              ? await view.provider.listProcesses({ withoutRespawn: true })
              : await view.provider.listProcesses()
      if (!view.isCurrent()) {
        throw new Error('Daemon changed during idle check')
      }
      if (view.kind === 'exited') {
        exited.set(processes, view.isCurrent)
      }
      return processes
    },
    hasDaemon: async (listing) => {
      const isCurrent = listing && exited.get(listing)
      if (listing && isCurrent) {
        exited.delete(listing)
        if (!isCurrent()) {
          throw new Error('Daemon changed during idle check')
        }
        return false
      }
      const view = await readDaemonProviderLifecycle()
      if (view.kind === 'uncertainty' || !view.isCurrent()) {
        throw new Error('Terminal daemon state is unverifiable')
      }
      return view.kind === 'installed'
    }
  }
}

async function startOrcadManagedIdleExit(
  input: OrcadIdleExitRuntimePorts & {
    config: OrcadManagedIdleExitConfig
    userDataPath: string
    version: string
  }
): Promise<void> {
  const { getCurrentDaemonPid, isDaemonTerminalAdmissionClosed } =
    await import('../../../daemon/providers/lifecycle/daemon-provider-state')
  const { countLiveOrcadDaemonSessions, retireOrcadDaemonIfIdle } =
    await import('../../daemon/orcad-daemon-retirement')
  const terminalPorts = await createOrcadIdleTerminalPorts()
  const idleRecord = createIdleStopRecordOwnership(input.userDataPath)
  const hasChatProviders = (): boolean =>
    (getStructuredAgentSessionHost()?.chatSessionCount() ?? 0) > 0
  const ports: OrcadManagedIdleExitPorts = {
    readClientActivity: () => input.rpc.readClientActivity(),
    listTerminals: terminalPorts.listTerminals,
    countDaemonSessions: countLiveOrcadDaemonSessions,
    hasDaemon: terminalPorts.hasDaemon,
    agentStates: input.agentStates,
    hasChatProviders,
    hasStagedMigration: input.hasStagedMigration,
    automationsBusy: input.automationsBusy,
    emulatorsBusy: input.emulatorsBusy,
    activationFenceExists
  }
  // Client/terminal evidence is already checked; recheck other work exit would destroy.
  const nonTerminalWorkProbes = createOrcadIdleProbes(input.config, ports).filter(
    (probe) => probe.name !== 'clients' && probe.name !== 'terminals'
  )
  const hasNonTerminalWork = async (): Promise<boolean> => {
    for (const probe of nonTerminalWorkProbes) {
      if (
        (await Promise.resolve()
          .then(probe.read)
          .catch(() => 'unverifiable')) !== 'idle'
      ) {
        return true
      }
    }
    return false
  }
  const dispose = installOrcadManagedIdleExit({
    config: input.config,
    ports,
    stop: async (evidence) => {
      // Replacement must target only the daemon incarnation that agreed to retire.
      const retiringPid = getCurrentDaemonPid()
      const outcome = await stopForIdle(input, evidence, retireOrcadDaemonIfIdle)
      // Clients/providers can return while the retirement reply is pending.
      const activity = input.rpc.readClientActivity()
      if (
        hasChatProviders() ||
        activity.openConnections > 0 ||
        activity.requestsInFlight > 0 ||
        activity.lastRequestAt > evidence.quietSince
      ) {
        discardOrcadIdleStopRecord(input.userDataPath)
        const daemon = await recoverDaemonAfterCancelledIdleStop(outcome, {
          admissionClosed: isDaemonTerminalAdmissionClosed,
          retireAgain: () => retireOrcadDaemonIfIdle(),
          replaceDaemon: async () => {
            if (retiringPid === null) {
              throw new Error('the retiring daemon never identified itself')
            }
            const { restartDaemon } =
              await import('../../../daemon/providers/lifecycle/daemon-provider-restart')
            await restartDaemon({ expectedDaemonPid: retiringPid, endpointMayBeGone: true })
          }
        })
        if (daemon === 'serving' || (await hasNonTerminalWork())) {
          return false
        }
        commitIdleStop(input.rpc, idleRecord)
        return true
      }
      if (idleStopMayReleaseWslHolder(process.env, outcome)) {
        try {
          requestOrcadWslHolderRelease(input.userDataPath)
        } catch (error) {
          console.error('[orcad] could not release the WSL distro holder:', error)
        }
      }
      // Same turn as the check above: no request can slip in between and be lost to the exit.
      commitIdleStop(input.rpc, idleRecord)
      return true
    }
  })
  input.registerCleanup(() => {
    dispose()
    idleRecord.onShutdown()
  })
}

/** Stop, then fence admission in the same turn (cleanup starts a microtask later), only when
 *  this idle stop owns the stop: a SIGTERM stop already under way is no idle stop. */
function commitIdleStop(
  rpc: OrcadIdleExitRuntimePorts['rpc'],
  idleRecord: ReturnType<typeof createIdleStopRecordOwnership>
): void {
  if (idleRecord.requestShutdown(requestIdleShutdown)) {
    rpc.fenceForIdleStop()
  }
}

/** Discard failed, overdue and externally superseded idle stops, including cleanup before request completion. */
export function createIdleStopRecordOwnership(userDataPath: string): {
  requestShutdown(request: OrcadShutdownTrigger | null): boolean
  onShutdown(): void
} {
  let idleOwnsStop = false
  // The holder release rides on the idle stop: a stop that is not idle must not end the distro.
  const discard = (): void => {
    discardOrcadIdleStopRecord(userDataPath)
    withdrawOrcadWslHolderRelease(userDataPath)
  }
  return {
    requestShutdown: (request) => {
      // Cleanup may run before the trigger returns, so establish ownership first.
      idleOwnsStop = true
      if (request?.('idle', discard) !== true) {
        idleOwnsStop = false
        discard()
      }
      return idleOwnsStop
    },
    onShutdown: () => {
      if (!idleOwnsStop) {
        discard()
      }
    }
  }
}

async function stopForIdle(
  input: { userDataPath: string; version: string },
  evidence: OrcadIdleExitEvidence,
  retireDaemon: () => Promise<OrcadDaemonRetirement>
): Promise<OrcadDaemonRetirement> {
  console.error(`[orcad] stopping: no client, terminal or job for ${evidence.timeoutMs}ms`)
  try {
    writeOrcadIdleStopRecord(input.userDataPath, evidence, input.version)
  } catch (error) {
    console.error('[orcad] could not record the idle stop:', error)
  }
  // Only the daemon’s atomic empty census can authorize retirement.
  const outcome = await retireDaemon().catch((error: unknown): OrcadDaemonRetirement => ({
    retirement: 'unverifiable',
    liveSessions: null,
    reason: String(error)
  }))
  console.error(
    `[orcad] terminal daemon on idle stop: ${outcome.retirement}${outcome.reason ? ` (${outcome.reason})` : ''}`
  )
  return outcome
}
