import { directProviderSpawnAdmission } from '../../../provider-relay/provider-relay-route'
import type { StructuredAgentSessionAcquireInput } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { AcpLoadHistory } from '../../history/acp-history-replay'
import { asReattachHistory } from '../../history/acp-reattach-history'
import type { AcpStructuredLane } from '../../journal/acp-structured-lane'
import { acpClientInfo } from '../../launch/acp-client-info'
import { runTrackedLaunchRefresh } from '../../shared-server/acp-shared-server-open-coordination'
import { acpSpawnWindowKey, withAcpSpawnWindow } from '../../launch/acp-launch-gate'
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
import type { AcpSharedServerPool } from '../../shared-server/acp-shared-server-pool'
import { isAntigravityIsolatedProfileHome } from '../../../antigravity/antigravity-isolated-profile'

type SpawnSlot = {
  lane: AcpStructuredLane | null
  reattaching: boolean
  history: AcpLoadHistory | null
  disposeChildObserver?: () => void
}

function sharedLaunchAccountKey(
  launch: AcpStructuredLaunch,
  sessionId?: string
): string | undefined {
  const { launchAccount: account } = launch.spec
  const prepared = launch.preparedAccount
  const foreign = prepared !== undefined && 'foreign' in prepared
  const login = prepared && !('foreign' in prepared) ? prepared : undefined
  return account?.usedBy?.(launch) === false || foreign
    ? undefined
    : (login?.key ?? account?.current(sessionId) ?? undefined)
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
  sharedServers?: AcpSharedServerPool
}): Promise<{
  connection: AcpStructuredConnection
  relayed: AcpRelayedProcess | null
  sharedTools: ReturnType<ReturnType<typeof acpSharedToolLaunch>['take']>
  launchPermission: Awaited<ReturnType<typeof keptAcpLaunchPermission>>
  releaseSpawnWindow: () => void
}> {
  const { deps, acquire, run, launch, sessionId, now, closedBeforeSpawn, slot, whenLane } = input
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
        admit || input.sharedServers
          ? undefined
          : await acpLaunchConnect(deps, launch, closedBeforeSpawn)
      const toolLaunchFor = (current: AcpStructuredLaunch): AcpStructuredLaunch =>
        current.spec.sharedServer && !input.sharedServers
          ? { ...current, spec: { ...current.spec, sharedToolProcess: undefined } }
          : current
      const buildProcessLaunch = (current: AcpStructuredLaunch, cwd: string) => ({
        command: current.command,
        args: current.args,
        cwd,
        ...acpProcessEnvironment(toolLaunchFor(current))
      })
      const toolLaunch = toolLaunchFor(launch)
      const initialRelayLaunch = buildProcessLaunch(launch, processCwd ?? launch.cwd)
      const shared = acpSharedToolLaunch(toolLaunch, { sessionId })
      const relayed = await shared.relay((kept) =>
        launchRelayedAcpAgent(input, kept, initialRelayLaunch)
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
          clientInfo: acpClientInfo(spec),
          // Only a chat can show a URL request's card, so other connections never advertise it.
          clientCapabilities: withAcpUrlElicitation(spec.dialect.clientCapabilities),
          retryBusyPrompts: spec.agent === 'omp',
          concurrentPrompts: spec.dialect.promptSteers === true,
          ...(spec.signIn ? { signIn: spec.signIn } : {}),
          ...acpRunRequests(launch, input.getSession, input.prompts),
          onExtensionNotification: (method: string, params: unknown) =>
            whenLane(() => {
              relayed?.turns.observeSessionUpdate(params)
              if (slot.reattaching) {
                slot.history?.keep(method, params)
              }
              const sent = slot.reattaching ? asReattachHistory(params) : params
              slot.lane?.apply(slot.lane.translator.notification(method, sent, now()))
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
        const connection = await shared.beforeSpawn(
          connectAcpWithSpawnAdmission(relayed ? undefined : admit, launch.release, async () => {
            const cwd = processCwd ?? (await resolveProcessCwd())
            const pinnedAccountId = deps.resolveSessionAccountTarget?.(sessionId) ?? null
            // The last wait before the spawn.
            let spawning = await currentAcpLaunchAccount(launch, closedBeforeSpawn, {
              sessionId,
              pinnedAccountId
            })
            const spawningProcessLaunch = buildProcessLaunch(spawning, cwd)
            let opened: AcpStructuredConnection
            if (input.sharedServers && !relayed) {
              let accountKey = sharedLaunchAccountKey(spawning, sessionId)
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
              const effectiveHome = spawning.accountHome ?? accountHome
              try {
                opened = await input.sharedServers.open({
                  launch: spawningProcessLaunch,
                  sessionId,
                  credentialStoreKey: acpSpawnWindowKey(effectiveHome),
                  isolatedProfile: Boolean(
                    effectiveHome && isAntigravityIsolatedProfileHome(effectiveHome)
                  ),
                  prefixArgs: spawning.prefixArgs,
                  stripArgs,
                  resolveArgs: sharedServerConfig?.resolveArgs,
                  isolatedCwd: sharedServerConfig?.isolatedCwd,
                  options: connectionOptions,
                  version: spawning.version,
                  accountKey,
                  refreshLaunch: () =>
                    runTrackedLaunchRefresh(refreshTracker, async () => {
                      const next = await currentAcpLaunchAccount(spawning, closedBeforeSpawn, {
                        force: true,
                        sessionId,
                        pinnedAccountId: deps.resolveSessionAccountTarget?.(sessionId) ?? null
                      })
                      spawning = next
                      accountKey = sharedLaunchAccountKey(next, sessionId)
                      const nextHome = next.accountHome ?? accountHome
                      return {
                        accountKey,
                        launch: buildProcessLaunch(next, cwd),
                        credentialStoreKey: acpSpawnWindowKey(nextHome),
                        isolatedProfile: Boolean(
                          nextHome && isAntigravityIsolatedProfileHome(nextHome)
                        )
                      }
                    }),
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
                      ...(server.spec.accountKey !== undefined && { key: server.spec.accountKey })
                    })
                })
              } catch (error) {
                await refreshTracker.get()?.catch(() => undefined)
                await spawning.release?.().catch(() => undefined)
                throw error
              }
              if (spawning.release) {
                const release = spawning.release
                opened.onExit(() => void release().catch(() => undefined))
              }
            } else {
              const connect =
                preflighted ?? (await acpLaunchConnect(deps, spawning, closedBeforeSpawn))
              opened = shared.connecting(connect)(spawningProcessLaunch, connectionOptions)
            }
            if (!spec.permissionModeConfig) {
              input.options.applied.set('permissionMode', fullAccess ? 'full-access' : 'ask')
            }
            // From here, cancellation closes this connection even before exit is proven.
            try {
              input.track(opened, spawning, handoff())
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
