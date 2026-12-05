import { providerRelayDeleteRunOf } from '../../../provider-relay/provider-relay-delete-proof'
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
  const key = [sessionId, run.relayId, run.workload, run.daemon.instance]
    .concat(String(run.daemon.pid), String(run.daemon.startedAtMs))
    .join('\0')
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
  const deleting = stopOnce(host, input).finally(() => {
    if (active.get(key) === deleting) {
      active.delete(key)
    }
  })
  active.set(key, deleting)
  return deleting
}

async function stopOnce(host: KeptDeleteHost, input: CodexKeptChatDelete): Promise<boolean> {
  // The record's run now is the one every answer below must be about.
  const captured = providerRelayDeleteRunOf(input.sessionId)
  if (!captured || !codexPooledRunIs(captured, input.run)) {
    return false
  }
  // A second resolve only after an unobserved exit (a lost relay, a hand-back): it asks the run's
  // daemon start, since the exited server is off the relay map by then.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const resolved = await host.kept.serverForDelete(input.sessionId, input.run, captured)
    if (resolved.kind !== 'server') {
      return resolved.kind === 'ended'
    }
    host.cancelIdleStop(resolved.server)
    const stopped = await stopUnopenedKeptCodexChat(resolved.server, {
      sessionId: input.sessionId,
      workload: input.run.workload,
      rootThreadIds: input.rootThreadIds
    })
    if (stopped || !resolved.server.exited || !resolved.server.keep.exitUnobserved) {
      return stopped
    }
  }
  return false
}
