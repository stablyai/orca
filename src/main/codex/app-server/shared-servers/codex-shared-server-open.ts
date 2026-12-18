import type { CodexAppServerLaunch } from '../codex-app-server-connection'
import {
  KeptProviderRelayEndedError,
  KeptProviderRelayUnreachableError
} from '../../../provider-relay/app-provider-relays'
import {
  forgetListedProviderRelayChat,
  noteProviderRelayReattachedFromLastRun
} from '../../../provider-relay/provider-relay-launch-inventory'
import {
  codexAccountMatches,
  codexPooledRunOf,
  placedCodexAccount,
  sameCodexRun,
  type CodexAccountTarget,
  type CodexPooledRun
} from './codex-shared-server-kept-runs'
import type { CodexKeptServers } from './codex-shared-server-kept-servers'
import {
  codexSharedServerExitedBeforeJoin,
  tagCodexSharedServerJoinError,
  withCodexSharedJoinProblemFacts
} from './codex-shared-server-problem-facts'
import type {
  CodexAppServerConnection,
  CodexAppServerConnectionHandlers
} from '../codex-app-server-connection-types'
import { codexSharedServerSpec, type CodexSharedServerOpenOptions } from './codex-shared-server-key'
import { CodexSharedServerLease } from './codex-shared-server-lease'
import type { CodexSharedServer } from './codex-shared-server'

type JoinHost = {
  relaying(): boolean
  kept: CodexKeptServers
  sample(): void
  liveServer(spec: CodexSharedServer['spec']): CodexSharedServer | undefined
  startServer(spec: CodexSharedServer['spec']): CodexSharedServer
  cancelIdleStop(server: CodexSharedServer): void
  freeUnleased(server: CodexSharedServer | null): void
  ready(server: CodexSharedServer): Promise<void>
}

export async function openCodexSharedServer(
  host: JoinHost,
  launch: CodexAppServerLaunch,
  handlers: CodexAppServerConnectionHandlers,
  options: CodexSharedServerOpenOptions
): Promise<CodexAppServerConnection> {
  const keepable = options.keepable !== false
  const { sessionId, start } = options
  const passive = start?.passive === true
  const launchSpec = await codexSharedServerSpec(
    launch,
    options.skillRoots,
    options.codexVersion,
    options.launchAccount
  )
  if (
    start?.current() === false ||
    (start && !passive && !codexAccountMatches(launchSpec, launchSpec))
  ) {
    throw new KeptProviderRelayUnreachableError(options.sessionId, 'held-by-other')
  }
  // A chat whose run ends with this app (a bot's) never shares a server that outlives it.
  const spec =
    keepable || !host.relaying() ? launchSpec : { ...launchSpec, key: `${launchSpec.key}:app` }
  host.sample()
  // A kept run is reattached where it runs, and stays kept, even when this launch's tools would
  // end with the app (its thread is open there); only a new server is chosen by keepability.
  const placedRun = () => (host.relaying() ? codexPooledRunOf(sessionId) : null)
  const check = (run: CodexPooledRun | null) => {
    if (start?.current() === false || !sameCodexRun(run, placedRun())) {
      throw new KeptProviderRelayUnreachableError(sessionId, 'held-by-other')
    }
  }
  const lookup = async (run: CodexPooledRun | null) => {
    check(run)
    if (!run) {
      if (passive) {
        throw new KeptProviderRelayEndedError(sessionId)
      }
      return { server: null, run }
    }
    const resolved = await host.kept
      .resolveServer(sessionId, run, launchSpec)
      .catch((error: unknown) => {
        if (start && error instanceof KeptProviderRelayEndedError && !passive) {
          return { kind: 'gone' as const }
        }
        throw error
      })
    const server = resolved.kind === 'server' ? resolved.server : null
    try {
      check(run)
      if (server) {
        guardKept(host.kept, sessionId, run, server, launchSpec, start)
        return { server, run }
      }
      const after = start ? await host.kept.barrier(sessionId, passive) : placedRun()
      if (passive) {
        throw new KeptProviderRelayEndedError(sessionId)
      }
      if (after && !sameCodexRun(run, after)) {
        throw new KeptProviderRelayUnreachableError(sessionId, 'held-by-other')
      }
      if (resolved.kind === 'gone') {
        host.kept.discard(sessionId, run)
      }
      return { server, run: after }
    } catch (error) {
      host.freeUnleased(server)
      throw error
    }
  }
  const resolveRun = () =>
    start && host.relaying() ? host.kept.barrier(sessionId, passive) : placedRun()
  let { server: kept, run } = await lookup(await resolveRun())
  if (!kept && !host.liveServer(spec) && options.freshStart) {
    const refusal = await options.freshStart(launch, spec.launch).catch((error: unknown) => {
      throw tagCodexSharedServerJoinError(error, 'fresh_start')
    })
    const placed = placedRun()
    if (!sameCodexRun(placed, run)) {
      // A run placed meanwhile takes its own gate; the observation predates it.
      ;({ server: kept, run } = await lookup(await resolveRun()))
    } else if (!host.liveServer(spec)) {
      const refused = refusal?.()
      if (refused) {
        throw tagCodexSharedServerJoinError(refused, 'fresh_start')
      }
    }
  }
  try {
    check(run)
  } catch (error) {
    host.freeUnleased(kept)
    throw error
  }
  const server = kept ?? host.liveServer(spec) ?? host.startServer(spec)
  const pausedAtJoin = server.pausedMs()
  host.cancelIdleStop(server)
  // Reserved before the server is ready, so concurrent opens join the same server.
  const lease = new CodexSharedServerLease(
    server,
    handlers,
    options.sessionId,
    spec.chatEnv,
    kept && run ? run.workload : null,
    keepable || kept !== null
  )
  server.leases.add(lease)
  try {
    await host.ready(server)
    if (server.closed) {
      throw codexSharedServerExitedBeforeJoin()
    }
    check(run)
    if (kept && run) {
      guardKept(host.kept, sessionId, run, kept, launchSpec, start, lease)
      forgetListedProviderRelayChat(sessionId)
      noteProviderRelayReattachedFromLastRun(sessionId)
    }
    server.keep.endedChats.delete(sessionId)
    host.kept.placeRun(sessionId, server, lease)
    await lease.announce().catch((error: unknown) => {
      throw tagCodexSharedServerJoinError(error, 'announce')
    })
    // The server can exit while onSpawned runs; that ends the reserved lease.
    if (lease.closed) {
      throw codexSharedServerExitedBeforeJoin()
    }
  } catch (error) {
    const tagged = withCodexSharedJoinProblemFacts(error, server, pausedAtJoin)
    if (lease.restored) {
      // A kept run's chat that couldn't join leaves its run as it was, for its next open.
      lease.endQuietly()
      server.leases.delete(lease)
      host.freeUnleased(server)
    } else {
      await server.release(lease).catch(() => {})
    }
    throw tagged
  }
  return lease
}

function guardKept(
  kept: CodexKeptServers,
  sessionId: string,
  run: CodexPooledRun,
  server: CodexSharedServer,
  target: CodexAccountTarget,
  start: CodexSharedServerOpenOptions['start'],
  joining?: CodexSharedServerLease
): void {
  if (server.keep.endedChats.has(sessionId) && start?.passive) {
    throw new KeptProviderRelayEndedError(sessionId)
  }
  if (start) {
    kept.refusePartial(sessionId, run)
  }
  if (
    !kept.matches(server, run) ||
    server.keep.endedChats.has(sessionId) ||
    [...server.leases].some((lease) => lease !== joining && lease.sessionId === sessionId) ||
    (start && !start.passive && !keptAccountMatches(sessionId, run, server, target))
  ) {
    throw new KeptProviderRelayUnreachableError(sessionId, 'held-by-other')
  }
}

export function keptAccountMatches(
  sessionId: string,
  run: CodexPooledRun,
  server: CodexSharedServer | undefined,
  target: CodexAccountTarget
): boolean {
  return codexAccountMatches(
    target,
    server && !server.relayed?.attach ? server.spec : null,
    placedCodexAccount(sessionId, run)
  )
}
