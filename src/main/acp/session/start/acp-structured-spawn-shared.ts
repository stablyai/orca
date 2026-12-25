import type { StructuredAgentSessionAcquireInput } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { ProviderProcessLaunch } from '../../../provider-process/provider-process-launch'
import { acpSpawnWindowKey } from '../../launch/acp-launch-gate'
import type { AcpLaunchFreshnessInput } from '../../launch/acp-launched-cli-freshness'
import { currentAcpLaunchAccount } from '../../launch/acp-structured-launch-preparation'
import type { AcpStructuredLaunch } from '../../launch/acp-structured-launch-resolution'
import type { AcpAgentConnectionOptions } from '../../process/acp-agent-connection'
import type { AcpStructuredConnection } from '../../process/acp-structured-connection'
import type { AcpSharedServerPool } from '../../shared-server/acp-shared-server-pool'
import type { AcpStructuredSessionAdapterDeps } from '../acp-structured-session-adapter-deps'
import { sharedLaunchAccountKey } from './acp-restart-account'

export async function openPooledAcpConnection(input: {
  sharedServers: AcpSharedServerPool
  deps: AcpStructuredSessionAdapterDeps
  acquire: StructuredAgentSessionAcquireInput
  sessionId: string
  accountHome: Parameters<typeof acpSpawnWindowKey>[0]
  processLaunch: ProviderProcessLaunch
  cwd: string
  spawning: AcpStructuredLaunch
  connectionOptions: AcpAgentConnectionOptions
  closedBeforeSpawn: () => void
  assertRestart?: Parameters<typeof currentAcpLaunchAccount>[2] extends infer O
    ? O extends { assertRestart?: infer A }
      ? A
      : never
    : never
  readCliStamp?: (launch: AcpLaunchFreshnessInput) => Promise<string | null>
  onLaunchUpdated: (next: AcpStructuredLaunch) => void
}): Promise<AcpStructuredConnection> {
  let spawning = input.spawning
  const { spec } = spawning
  let accountKey = sharedLaunchAccountKey(spawning)
  const directLoginRevision = spec.launchAccount?.directLoginRevision
  const authSignature = spawning.antigravityChatAuth
    ? JSON.stringify(spawning.antigravityChatAuth)
    : undefined
  const sharedServerConfig = typeof spec.sharedServer === 'object' ? spec.sharedServer : undefined
  const pendingRefresh: { current: Promise<unknown> | null } = { current: null }
  let opened: AcpStructuredConnection
  try {
    opened = await input.sharedServers.open({
      launch: { ...input.processLaunch, args: spawning.args, cwd: input.cwd },
      sessionId: input.sessionId,
      credentialStoreKey: acpSpawnWindowKey(input.accountHome),
      prefixArgs: spawning.prefixArgs,
      stripArgs: sharedServerConfig?.stripArgs,
      resolveArgs: sharedServerConfig?.resolveArgs,
      isolatedCwd: sharedServerConfig?.isolatedCwd,
      options: input.connectionOptions,
      version: spawning.version,
      accountKey,
      refreshAccountKey: async () => {
        const run = currentAcpLaunchAccount(spawning, input.closedBeforeSpawn, {
          assertRestart: input.assertRestart,
          force: true
        }).then((next) => {
          spawning = next
          input.onLaunchUpdated(next)
          accountKey = sharedLaunchAccountKey(next)
          return accountKey
        })
        pendingRefresh.current = run
        try {
          return await run
        } finally {
          if (pendingRefresh.current === run) {
            pendingRefresh.current = null
          }
        }
      },
      authSignature,
      ...(directLoginRevision
        ? { loginRevision: () => (accountKey === '' ? directLoginRevision() : undefined) }
        : {}),
      sharedToolProvider: spec.sharedToolProcess ? spec.agent : undefined,
      privateTempDirectory: spec.privateTempDirectory,
      agent: spec.agent,
      dataDirectory: input.deps.dataDirectory,
      launchGate: spec.launchGate,
      clientInfo: input.connectionOptions.clientInfo ?? undefined,
      clientCapabilities: input.connectionOptions.clientCapabilities,
      signal: input.acquire.signal,
      closedBeforeSpawn: input.closedBeforeSpawn,
      resolveCwd: spec.processCwd,
      logger: input.deps.logger,
      ...(input.readCliStamp ? { readCliStamp: () => input.readCliStamp!(spawning) } : {}),
      onServerSpawned: (server) =>
        spec.launchAccount?.spawned?.(server, {
          sessionId: input.sessionId,
          ...(server.spec.accountKey === undefined ? {} : { key: server.spec.accountKey })
        })
    })
  } catch (error) {
    // Keep the spawn window held until an aborted mid-open credential preparation settles.
    await pendingRefresh.current?.catch(() => undefined)
    await spawning.release?.().catch(() => undefined)
    throw error
  }
  if (spawning.release) {
    const releaseFiles = spawning.release
    opened.onExit(() => void releaseFiles().catch(() => undefined))
  }
  return opened
}
