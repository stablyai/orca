import {
  providerRelayDeleteRunCurrent,
  providerRelayDeleteRunOf,
  type ProviderRelayDeleteRun
} from '../../../provider-relay/provider-relay-delete-proof'
import type { CodexSharedServer } from './codex-shared-server'
import { codexPooledRunIs, type CodexPooledRun } from './codex-shared-server-kept-runs'
import type { CodexKeptServers } from './codex-shared-server-kept-servers'
import { stopUnopenedKeptCodexChat } from './codex-shared-server-writer-stop'

export type CodexKeptChatDelete = {
  sessionId: string
  run: CodexPooledRun
  rootThreadIds: readonly string[]
}

/** What a pool lends a delete: its kept servers, and its idle stop to hold off meanwhile. */
type KeptDeleteHost = {
  owner: object
  kept: Pick<CodexKeptServers, 'serverForDelete'>
  cancelIdleStop: (server: CodexSharedServer) => void
}

/** Deletes in flight per pool and run, so concurrent deletes of one run share one proof. */
const inFlight = new WeakMap<object, Map<string, Promise<boolean>>>()

/** Stops an unopened chat's part of a kept run for its delete; true only once that is proven. */
export function stopKeptCodexChat(
  host: KeptDeleteHost,
  input: CodexKeptChatDelete
): Promise<boolean> {
  const { sessionId, run } = input
  const captured = providerRelayDeleteRunOf(sessionId)
  if (!captured || !codexPooledRunIs(captured, run)) {
    return Promise.resolve(false)
  }
  const { instance, pid, startedAtMs } = run.daemon
  const key = JSON.stringify([
    sessionId,
    captured.fence,
    run.relayId,
    run.workload,
    instance,
    pid,
    startedAtMs
  ])
  let deletes = inFlight.get(host.owner)
  if (!deletes) {
    deletes = new Map()
    inFlight.set(host.owner, deletes)
  }
  const joined = deletes.get(key)
  if (joined) {
    return joined
  }
  const active = deletes
  const deleting = stopOnce(host, input, captured).finally(() => {
    if (active.get(key) === deleting) {
      active.delete(key)
    }
  })
  active.set(key, deleting)
  return deleting
}

async function stopOnce(
  host: KeptDeleteHost,
  input: CodexKeptChatDelete,
  captured: ProviderRelayDeleteRun
): Promise<boolean> {
  // A second resolve only after an unobserved exit (a lost relay, a hand-back): it asks the run's
  // daemon start, since the exited server is off the relay map by then.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const resolved = await host.kept.serverForDelete(input.sessionId, input.run, captured)
    if (!providerRelayDeleteRunCurrent(input.sessionId, captured)) {
      return false
    }
    if (resolved.kind !== 'server') {
      return resolved.kind === 'ended'
    }
    host.cancelIdleStop(resolved.server)
    const stopped = await stopUnopenedKeptCodexChat(resolved.server, {
      sessionId: input.sessionId,
      workload: input.run.workload,
      fence: captured.fence,
      rootThreadIds: input.rootThreadIds
    })
    if (stopped) {
      const current = providerRelayDeleteRunOf(input.sessionId)
      return current === null || providerRelayDeleteRunCurrent(input.sessionId, captured)
    }
    if (!resolved.server.exited || !resolved.server.keep.exitUnobserved) {
      return false
    }
  }
  return false
}
