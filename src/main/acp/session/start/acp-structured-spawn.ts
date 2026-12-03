import { directProviderSpawnAdmission } from '../../../provider-relay/provider-relay-route'
import type { StructuredAgentSessionAcquireInput } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { AcpLoadHistory } from '../../history/acp-history-replay'
import { asReattachHistory } from '../../history/acp-reattach-history'
import type { AcpStructuredLane } from '../../journal/acp-structured-lane'
import { acpClientInfo } from '../../launch/acp-client-info'
import { withAcpSpawnWindow } from '../../launch/acp-launch-gate'
import {
  acpLaunchConnect,
  connectAcpWithSpawnAdmission,
  currentAcpLaunchAccount
} from '../../launch/acp-structured-launch-preparation'
import { acpProcessCwd } from '../../launch/acp-launch-invocation'
import {
  acpProcessEnvironment,
  type AcpStructuredLaunch
} from '../../launch/acp-structured-launch-resolution'
import type { AcpStructuredOptions } from '../../options/acp-structured-options'
import { launchRelayedAcpAgent, type AcpRelayedProcess } from '../../process/acp-kept-agent'
import { keptAcpLaunchPermission } from '../../process/acp-kept-launch-permission'
import { acpSpecRelays } from '../../process/acp-relay-work-markers'
import type { AcpStructuredConnection } from '../../process/acp-structured-connection'
import type { AcpStructuredPrompts } from '../../requests/acp-structured-prompts'
import { withAcpUrlElicitation } from '../../requests/acp-url-elicitation'
import { acpSharedToolLaunch } from '../acp-shared-tool-launch'
import type { AcpStructuredSessionAdapterDeps } from '../acp-structured-session-adapter-deps'
import { acpRunRequests } from '../acp-tool-free-run'
import type { AcpStructuredChild } from '../children/acp-structured-child'

type SpawnSlot = {
  lane: AcpStructuredLane | null
  reattaching: boolean
  history: AcpLoadHistory | null
  disposeChildObserver?: () => void
}

/** Acquires the account's startup window, spawns (or reattaches) the ACP connection, and hands
 *  window ownership to `track` once the connection is created. */
export async function spawnAcpStructuredConnection(input: {
  deps: AcpStructuredSessionAdapterDeps
  acquire: StructuredAgentSessionAcquireInput
  run: StructuredAgentSessionAcquireInput
  launch: AcpStructuredLaunch
  sessionId: string
  now: () => number
  abandoned: () => boolean
  closedBeforeSpawn: () => void
  slot: SpawnSlot
  whenLane: (deliver: () => void) => void
  options: AcpStructuredOptions
  prompts: AcpStructuredPrompts
  getSession: () => AcpStructuredChild | null
  onConnectionLost: (session: AcpStructuredChild | null, error: Error) => void
  onExit: (session: AcpStructuredChild | null) => void
  track: (
    connection: AcpStructuredConnection,
    launch: AcpStructuredLaunch,
    release?: () => void
  ) => void
}): Promise<{
  connection: AcpStructuredConnection
  relayed: AcpRelayedProcess | null
  sharedTools: ReturnType<ReturnType<typeof acpSharedToolLaunch>['take']>
  launchPermission: Awaited<ReturnType<typeof keptAcpLaunchPermission>>
  releaseSpawnWindow: () => void
}> {
  const { deps, acquire, run, launch, sessionId, now, closedBeforeSpawn, slot, whenLane } = input
  const { spec } = launch
  return withAcpSpawnWindow(
    spec.launchGate,
    launch.accountHome ?? launch.launchedAccountHome ?? acquire.launch?.accountHome,
    acquire.signal,
    () => {
      void launch.release?.().catch(() => undefined)
      closedBeforeSpawn()
    },
    async (releaseWindow, handoff) => {
      const admit = directProviderSpawnAdmission()
      const resolveProcessCwd = () =>
        acpProcessCwd(launch).catch(async (error: unknown) => {
          await launch.release?.().catch(() => undefined)
          throw error
        })
      // Relay candidates need their cwd for routing. Direct-only launches can wait for admission.
      const processCwd = admit && !acpSpecRelays(deps.spec) ? undefined : await resolveProcessCwd()
      const preflighted = admit
        ? undefined
        : await acpLaunchConnect(deps, launch, closedBeforeSpawn)
      const { command, args } = launch
      const processLaunch = {
        command,
        args,
        cwd: processCwd ?? launch.cwd,
        ...acpProcessEnvironment(launch)
      }
      const shared = acpSharedToolLaunch(launch, { sessionId })
      const relayed = await shared.relay((kept) =>
        launchRelayedAcpAgent(input, kept, processLaunch)
      )
      if (relayed?.reattached) {
        releaseWindow()
      }
      try {
        const sharedTools = shared.take(relayed?.reattached === true)
        const launchPermission = await keptAcpLaunchPermission(spec, relayed, launch, run)
        // Cancellation owns no connection yet: the relayed agent goes as a tracked one would.
        if (relayed && input.abandoned()) {
          await relayed.managed.close().catch(() => undefined)
        }
        const fullAccess = launchPermission.permission === 'full-access'
        const connection = await shared.beforeSpawn(
          connectAcpWithSpawnAdmission(relayed ? undefined : admit, launch.release, async () => {
            const cwd = processCwd ?? (await resolveProcessCwd())
            const connect = preflighted ?? (await acpLaunchConnect(deps, launch, closedBeforeSpawn))
            // The last wait before the synchronous spawn.
            const spawning = await currentAcpLaunchAccount(launch, closedBeforeSpawn)
            const connection = shared.connecting(connect)(
              { ...processLaunch, cwd },
              {
                ...(relayed ? { relayed } : {}),
                clientInfo: acpClientInfo(spec),
                // Only a chat can show a URL request's card, so other connections never advertise it.
                clientCapabilities: withAcpUrlElicitation(spec.dialect.clientCapabilities),
                retryBusyPrompts: spec.agent === 'omp',
                concurrentPrompts: spec.dialect.promptSteers === true,
                ...(spec.signIn ? { signIn: spec.signIn } : {}),
                ...acpRunRequests(launch, input.getSession, input.prompts),
                onExtensionNotification: (method, params) =>
                  whenLane(() => {
                    relayed?.turns.observeSessionUpdate(params)
                    if (slot.reattaching) {
                      slot.history?.keep(method, params)
                    }
                    const sent = slot.reattaching ? asReattachHistory(params) : params
                    slot.lane?.apply(slot.lane.translator.notification(method, sent, now()))
                  }),
                onDiagnostic: (message) =>
                  deps.logger?.warn('ACP agent protocol diagnostic', {
                    scope: 'acp-diagnostic',
                    sessionId,
                    message
                  }),
                // Protocol loss may leave the process alive; stdout EOF alone does not trigger this.
                onClose: (error) => {
                  slot.disposeChildObserver?.()
                  const session = input.getSession()
                  session?.historyCatchUp?.abort()
                  input.onConnectionLost(session, error)
                },
                // Read final diagnostics at process exit, which may follow stdout EOF.
                onExit: () => {
                  slot.disposeChildObserver?.()
                  releaseWindow()
                  sharedTools?.end()
                  const session = input.getSession()
                  session?.historyCatchUp?.abort()
                  input.onExit(session)
                }
              }
            )
            if (!spec.permissionModeConfig) {
              input.options.applied.set('permissionMode', fullAccess ? 'full-access' : 'ask')
            }
            // From here, cancellation closes this connection even before exit is proven.
            input.track(connection, spawning, handoff())
            return connection
          })
        )
        return {
          connection,
          relayed,
          sharedTools,
          launchPermission,
          releaseSpawnWindow: releaseWindow
        }
      } catch (error) {
        if (relayed && !relayed.reattached) {
          const closed = await relayed.managed.close().catch(() => null)
          if (closed?.root !== 'exited') {
            relayed.managed.onExit(handoff())
          }
        }
        throw error
      }
    }
  )
}
