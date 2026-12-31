import type { spawnCodexAppServerConnection } from '../codex-app-server-connection'
import type { CodexAppServerExit } from '../codex-app-server-connection-types'
import {
  providerLaunchFailed,
  providerSpawnAbsent
} from '../../../provider-process/provider-executable-missing'
import { initializeCodexAppServerConnection } from '../codex-app-server-handshake'
import { isCodexRelayReplay } from '../codex-app-server-relay'
import type { KeptProviderRelay } from '../../../provider-relay/app-provider-relays'
import { isUnexpectedCodexServerExit } from '../codex-server-exit-cause'
import {
  reportCodexServerStarted,
  reportCodexSharedServerProblem
} from '../codex-server-launch-telemetry'
import type { CodexSharedServer } from './codex-shared-server'
import { codexFrameThreadId } from './codex-shared-server-frames'
import { retiringHungCodexServers } from './codex-shared-server-hang-watch'
import {
  codexSharedServerProblemFacts,
  tagCodexSharedServerJoinError
} from './codex-shared-server-problem-facts'
import { readProcessStartTimeMs } from '../../../runtime/agent-session/ownership/agent-session-process-identity-probe'

const INITIALIZE_TIMEOUT_MS = 30_000

/** A server the terminal daemon runs: its relay's key, and when kept, its relay. */
export type CodexSharedServerRelayed = { chatKey: string; attach?: KeptProviderRelay }

/**
 * Replayed lines a chat's thread/resume rebuilds (from history and the running turn), so a replay
 * never adds to its snapshot. Anything else replayed (plan updates, goals, terminal input, request
 * control) still counts.
 */
export const REBUILT_BY_RESUME: ReadonlySet<string> = new Set([
  'turn/started',
  'turn/completed',
  'item/started',
  'item/completed',
  'item/agentMessage/delta',
  'item/reasoning/textDelta',
  'item/reasoning/summaryTextDelta',
  'item/reasoning/summaryPartAdded',
  'item/plan/delta',
  'item/commandExecution/outputDelta'
])

/**
 * Connects and initializes the server (a kept one answers from its first app's initialize). Each
 * chat rebuilds from Codex when it reopens, so a kept one's replay carries only what resume can't
 * give back: its requests, and frames resume doesn't rebuild.
 */
export async function startCodexSharedServer(
  server: CodexSharedServer,
  connect: typeof spawnCodexAppServerConnection,
  relayed: CodexSharedServerRelayed | undefined
): Promise<void> {
  let initialized = false
  let counted = false
  let reattached = false
  let initializeExit: { error: Error; exit: CodexAppServerExit } | undefined
  const open = retiringHungCodexServers(connect, server)
  const connection = await open(server.spec.launch, {
    sharedServer: true,
    onNotification: (method, params) => {
      if (server.unanswered.hasThreadWatches) {
        const threadId = codexFrameThreadId(params)
        if (threadId) {
          server.unanswered.heard(threadId)
        }
      }
      server.turns.observe(method, params)
      if (method === 'thread/closed' && !isCodexRelayReplay(server.physicalConnection?.relay)) {
        const threadId = codexFrameThreadId(params)
        if (threadId) {
          server.threadClosings.closed(threadId)
        }
      }
      const replaying = isCodexRelayReplay(server.physicalConnection?.relay)
      if (REBUILT_BY_RESUME.has(method) && replaying) {
        return
      }
      server.router.onNotification(method, params, replaying)
    },
    onServerRequest: (request) => {
      if (server.unanswered.hasThreadWatches) {
        const threadId = codexFrameThreadId(request.params)
        if (threadId) {
          server.unanswered.heard(threadId)
        }
      }
      server.router.onServerRequest(request)
    },
    onUnhandledFrame: (kind, payload) => {
      if (!server.router.onUnhandledFrame(kind, payload)) {
        console.warn(`[codex-shared-server] ${kind}`, server.pid ?? '')
      }
    },
    onClose: (error) => {
      // Unusable from here even before its exit is proven; new chats must not pick it.
      server.draining = true
      server.unanswered.dispose()
      for (const lease of server.leases) {
        lease.serverClosing(error)
      }
    },
    onExit: (error, exit) => {
      if (!initialized && exit?.expected === false) {
        initializeExit = { error, exit }
      }
      if (
        initialized &&
        (counted || reattached) &&
        !server.exited &&
        !server.keep.toDaemon &&
        !server.keep.isHandedOff &&
        isUnexpectedCodexServerExit(exit, server.physicalConnection?.relay?.handedOff?.() === true)
      ) {
        reportCodexSharedServerProblem(
          exit?.endedBy ? 'protocol_failure' : 'crashed',
          codexSharedServerProblemFacts(server, 'running', { error, exit }),
          counted
        )
      }
      server.exitedWith(error)
    }
  }).catch((error: unknown) => {
    const tagged = tagCodexSharedServerJoinError(error, 'spawn')
    server.exitedWith(tagged)
    throw tagged
  })
  server.physicalConnection = connection
  if (relayed && connection.pid !== undefined) {
    // Its chats' runs name it; their exit proof needs its start time, or a reused pid stays "maybe".
    server.keep.serverStartTimeMs = (await readProcessStartTimeMs(connection.pid)) ?? undefined
  }
  try {
    // The native chat pool negotiates once; individual leases never send initialize to Codex.
    server.initializeResult = await initializeCodexAppServerConnection(
      connection,
      INITIALIZE_TIMEOUT_MS,
      { mcpApps: true }
    )
    initialized = true
    reattached = connection.relay?.reattached === true
    if (!reattached && !server.exited) {
      counted = reportCodexServerStarted('shared', Boolean(connection.relay))
    }
  } catch (error) {
    // A server that never initialized serves nobody; the next chat gets a fresh one.
    server.draining = true
    void connection.close()
    const spawnFailed = providerSpawnAbsent(error) || providerLaunchFailed(error)
    throw tagCodexSharedServerJoinError(
      error,
      spawnFailed ? 'spawn' : 'initialize',
      !spawnFailed && initializeExit && initializeExit.error === error
        ? initializeExit.exit
        : undefined
    )
  }
  if (connection.relay?.reattached) {
    // Its replay flows once the kept answer to initialize is in.
    void connection.relay.releaseOutput()
  }
}
