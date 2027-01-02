import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import type { ManagedProviderProcess } from '../../provider-process/managed-provider-process'
import { ProviderRelayError } from '../protocol/provider-relay-error'
import type { ProviderRelaySpawnResult } from '../protocol/daemon-provider-relay-protocol'
import type { ProviderRelay } from './provider-relay'
import { closeRelayForRemoval } from './provider-relay-close-state'

const SHARED_CONTAINED_AGENTS: ReadonlySet<string> = new Set(['codex-shared'])

export function observeProviderRelaySpawn(
  { child }: ManagedProviderProcess,
  ownsJob?: () => Promise<boolean>
) {
  const failure: { error?: Error & { code?: unknown } } = {}
  const onError = (error: Error & { code?: unknown }): void => void (failure.error ??= error)
  child.on('error', onError)

  return async (
    relay: ProviderRelay,
    fenced: boolean,
    acceptsWork: () => boolean,
    publish: (result: ProviderRelaySpawnResult, scopeFailed?: boolean) => ProviderRelaySpawnResult
  ): Promise<ProviderRelaySpawnResult> => {
    const ready = child.ready?.then(
      () => true,
      () => false
    )
    const started = await (ready && fenced && !child.cancelStart
      ? withTimeout(ready, 15_000, false)
      : ready)
    child.off('error', onError)
    // Read before the cleanup below: a close asked for meanwhile ended this start on purpose.
    const scopeFailed = child.scopeFailed === true && !relay.closeRequested
    if (!acceptsWork() || (fenced && (started === false || child.pid === undefined))) {
      if (fenced && !(await closeRelayForRemoval(relay, undefined, false)).closed) {
        throw new ProviderRelayError('relay_spawn_unproven')
      }
      return publish({ refused: 'unavailable' }, scopeFailed)
    }
    if (child.pid !== undefined) {
      const agent = relay.info().agent
      if (
        agent &&
        SHARED_CONTAINED_AGENTS.has(agent) &&
        ownsJob &&
        (!(await ownsJob()) || !acceptsWork())
      ) {
        if (!(await closeRelayForRemoval(relay, undefined, false)).closed) {
          throw new ProviderRelayError('relay_spawn_unproven')
        }
        return publish({ refused: 'unavailable' })
      }
      return publish({ relayId: relay.relayId, pid: child.pid })
    }
    const { error } = failure
    const code = typeof error?.code === 'string' ? error.code : 'UNKNOWN'
    const message = error?.message ?? 'Provider launch failed'
    return publish({ spawnError: { code, message } }, scopeFailed)
  }
}
