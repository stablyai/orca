import { sharedLaunchAccountKey, restartSpawnGuard } from './acp-restart-account'
export { restartKeptAccount } from './acp-restart-account'
import { directProviderSpawnAdmission } from '../../../provider-relay/provider-relay-route'
import type { StructuredAgentSessionAcquireInput } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { asReattachHistory } from '../../history/acp-reattach-history'
import type { AcpSessionLaneSlot } from '../acp-session-lane-slot'
import { acpConnectionProtocolOptions } from '../../launch/acp-client-info'
import { acpSpawnWindowKey, withAcpSpawnWindow } from '../../launch/acp-launch-gate'
import {
  acpLaunchConnect,
  connectAcpWithSpawnAdmission,
  currentAcpLaunchAccount
} from '../../launch/acp-structured-launch-preparation'
import { acpProcessCwd, assertAcpFullAccessAllowed } from '../../launch/acp-launch-invocation'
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
import type { AcpSharedServerPool } from '../../shared-server/acp-shared-server-pool'

type SpawnSlot = Pick<AcpSessionLaneSlot, 'lane' | 'reattaching' | 'history'> &
  Partial<Pick<AcpSessionLaneSlot, 'disposeChildObserver'>>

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
    release?: () => void,
    keptAccountKey?: string
  ) => void
  sharedServers?: AcpSharedServerPool
}): Promise<{
  connection: AcpStructuredConnection
  launch: AcpStructuredLaunch
  relayed: AcpRelayedProcess | null
  sharedTools: ReturnType<ReturnType<typeof acpSharedToolLaunch>['take']>
  launchPermission: Awaited<ReturnType<typeof keptAcpLaunchPermission>>
  releaseSpawnWindow: () => void
}> {
  const { deps, acquire, run, launch, sessionId, now, slot, whenLane } = input
  const assertRestart = restartSpawnGuard(acquire, launch)
  const closedBeforeSpawn = () => {
    input.closedBeforeSpawn()
    assertRestart?.()
    assertAcpFullAccessAllowed(launch)
  }
  const { spec } = launch
  const accountHome =
    launch.accountHome ?? launch.launchedAccountHome ?? acquire.launch?.accountHome
  return withAcpSpawnWindow(
    spec.launchGate,
    accountHome,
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
      const preflighted =
        admit || input.sharedServers || assertRestart
          ? undefined
          : await acpLaunchConnect(deps, launch, closedBeforeSpawn)
      const { command, args } = launch
      // A spec using sharedToolProcess solely for Orca's shared server needs disk tokens only when
      // a shared server pool is active; dedicated single-process launches keep their sealed env.
      const toolLaunch =
        spec.sharedServer && !input.sharedServers
          ? { ...launch, spec: { ...spec, sharedToolProcess: undefined } }
          : launch
      const processLaunch = {
        command,
        args,
        cwd: processCwd ?? launch.cwd,
        ...acpProcessEnvironment(toolLaunch)
      }
      const shared = acpSharedToolLaunch(toolLaunch, { sessionId })
      const relayed = await shared.relay((kept) =>
        launchRelayedAcpAgent(
          { ...input, assertRestart, launchAccountKey: sharedLaunchAccountKey(launch) },
          kept,
          processLaunch
        )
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
        const connectionOptions = {
          ...(relayed ? { relayed } : {}),
          ...acpConnectionProtocolOptions(spec),
          // Only a chat can show a URL request's card, so other connections never advertise it.
          clientCapabilities: withAcpUrlElicitation(spec.dialect.clientCapabilities),
          steerMethod: spec.dialect.steerMethod,
          promptBusy: spec.dialect.promptBusy,
          concurrentPrompts: spec.dialect.promptSteers === true,
          ...(spec.signIn ? { signIn: spec.signIn } : {}),
          ...acpRunRequests(launch, input.getSession, input.prompts),
          onExtensionNotification: (method: string, params: unknown) =>
            whenLane(() => {
              relayed?.turns.observeSessionUpdate(params)
              if (slot.reattaching) {
                slot.history?.keep(method, params)
              }
              const changed = spec.dialect.contextWindows?.changed(method, params)
              if (changed && changed.sessionId === slot.lane?.translator.providerSessionId) {
                input.options.adoptContextWindow(changed.model, changed.size)
                if (!slot.reattaching) {
                  slot.lane.apply(
                    slot.lane.translator.contextModels(input.options.runningModels(), now())
                  )
                }
              }
              const sent = slot.reattaching ? asReattachHistory(params) : params
              slot.lane?.apply(slot.lane.translator.notification(method, sent, now()))
              if (!slot.reattaching) {
                input.getSession()?.turns?.syncQueueBoundary()
              }
            }),
          onDiagnostic: (message: string) =>
            deps.logger?.warn('ACP agent protocol diagnostic', {
              scope: 'acp-diagnostic',
              sessionId,
              message
            }),
          // Protocol loss may leave the process alive; stdout EOF alone does not trigger this.
          onClose: (error: Error) => {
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
        let spawnedLaunch = launch
        const connection = await shared.beforeSpawn(
          connectAcpWithSpawnAdmission(relayed ? undefined : admit, launch.release, async () => {
            const cwd = processCwd ?? (await resolveProcessCwd())
            // The last wait before the spawn.
            let spawning = await currentAcpLaunchAccount(launch, closedBeforeSpawn, {
              assertRestart
            })
            spawnedLaunch = spawning
            let opened: AcpStructuredConnection
            if (input.sharedServers && !relayed) {
              let accountKey = sharedLaunchAccountKey(spawning)
              const directLoginRevision = spawning.spec.launchAccount?.directLoginRevision
              const authSignature = spawning.antigravityChatAuth
                ? JSON.stringify(spawning.antigravityChatAuth)
                : undefined
              const sharedServerConfig =
                typeof spec.sharedServer === 'object' ? spec.sharedServer : undefined
              const stripArgs = sharedServerConfig?.stripArgs
              let pendingRefresh: Promise<unknown> | null = null
              const refreshTracker = {
                set: (run: Promise<unknown> | null) => {
                  pendingRefresh = run
                },
                get: () => pendingRefresh
              }
              try {
                opened = await input.sharedServers.open({
                  launch: { ...processLaunch, args: spawning.args, cwd },
                  sessionId,
                  credentialStoreKey: acpSpawnWindowKey(accountHome),
                  prefixArgs: spawning.prefixArgs,
                  stripArgs,
                  resolveArgs: sharedServerConfig?.resolveArgs,
                  isolatedCwd: sharedServerConfig?.isolatedCwd,
                  options: connectionOptions,
                  version: spawning.version,
                  accountKey,
                  refreshAccountKey: async () => {
                    const run = currentAcpLaunchAccount(spawning, closedBeforeSpawn, {
                      assertRestart,
                      force: true
                    }).then((next) => {
                      spawning = next
                      spawnedLaunch = next
                      accountKey = sharedLaunchAccountKey(next)
                      return accountKey
                    })
                    refreshTracker.set(run)
                    try {
                      return await run
                    } finally {
                      if (refreshTracker.get() === run) {
                        refreshTracker.set(null)
                      }
                    }
                  },
                  authSignature,
                  ...(directLoginRevision
                    ? {
                        loginRevision: () => (accountKey === '' ? directLoginRevision() : undefined)
                      }
                    : {}),
                  sharedToolProvider: spec.sharedToolProcess ? spec.agent : undefined,
                  privateTempDirectory: spec.privateTempDirectory,
                  agent: spec.agent,
                  dataDirectory: deps.dataDirectory,
                  launchGate: spec.launchGate,
                  clientInfo: connectionOptions.clientInfo,
                  clientCapabilities: connectionOptions.clientCapabilities,
                  signal: acquire.signal,
                  closedBeforeSpawn,
                  resolveCwd: spec.processCwd,
                  logger: deps.logger,
                  onServerSpawned: (server) =>
                    spec.launchAccount?.spawned?.(server, {
                      sessionId,
                      ...(server.spec.accountKey === undefined
                        ? {}
                        : { key: server.spec.accountKey })
                    })
                })
              } catch (error) {
                // Keep the spawn window held until an aborted mid-open credential preparation settles.
                await refreshTracker.get()?.catch(() => undefined)
                await spawning.release?.().catch(() => undefined)
                throw error
              }
              if (spawning.release) {
                const releaseFiles = spawning.release
                opened.onExit(() => void releaseFiles().catch(() => undefined))
              }
            } else {
              const connect =
                preflighted ?? (await acpLaunchConnect(deps, spawning, closedBeforeSpawn))
              opened = shared.connecting(connect)(
                { ...processLaunch, args: spawning.args, cwd },
                connectionOptions
              )
            }
            if (!spec.permissionModeConfig) {
              input.options.applied.set('permissionMode', fullAccess ? 'full-access' : 'ask')
            }
            // From here, cancellation closes this connection even before exit is proven.
            try {
              input.track(opened, spawning, handoff(), relayed?.keptAccountKey)
            } catch (error) {
              const closed = await opened.close().catch(() => false)
              if (closed || opened.sharedHasLiveSiblings) {
                releaseWindow()
              } else {
                opened.onExit(releaseWindow)
              }
              throw error
            }
            return opened
          })
        )
        return {
          connection,
          launch: spawnedLaunch,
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
