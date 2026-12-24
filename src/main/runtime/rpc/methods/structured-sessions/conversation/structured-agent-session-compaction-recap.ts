import { waitForPromiseWithSignal } from '../../../../../../shared/concurrency/abort-signal-reason'
import { CompactionRecapParams } from '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-params'
import { isNativeLocalLocation } from '../../../../../../shared/execution-host/execution-host'
import { projectStructuredItemToNativeChat } from '../../../../../../shared/agent-session/view/structured-agent-session-projection'
import {
  latestCodexCompactionId,
  CODEX_RECAP_TAIL_LIMIT
} from '../../../../../../shared/native-chat/transcript/notices/codex-compaction-recap'
import { defineMethod } from '../../../core'
import { requireInstalledStructuredHost } from '../creation/structured-agent-session-gate'

const pending = new Map<string, Promise<string>>()

export const COMPACTION_RECAP_METHOD = defineMethod({
  name: 'agentSession.compactionRecap',
  permission: 'workspace',
  share: 'not-shared',
  params: CompactionRecapParams,
  handler: async ({ sessionId, itemId, locale }, ctx): Promise<{ text: string }> => {
    const host = await requireInstalledStructuredHost(ctx, sessionId)
    // Only the current branch can answer. Fail closed if the marker fell outside the bounded tail.
    const { page } = await host.history({
      sessionId,
      direction: 'tail',
      limit: CODEX_RECAP_TAIL_LIMIT
    })
    const messages = page.items
      .filter(
        ({ body }) => body.kind === 'status' || (body.kind === 'message' && body.role === 'system')
      )
      .map(projectStructuredItemToNativeChat)
      .filter((message) => message !== null)
    const work = await host.currentWork(sessionId, { signal: ctx.signal })
    const record = host.deps.store.getRecord(sessionId)
    if (
      !record ||
      record.provider !== 'codex' ||
      !isNativeLocalLocation(record.location) ||
      work?.working() ||
      latestCodexCompactionId(messages) !== itemId
    ) {
      throw new Error('Compaction recap unavailable')
    }
    const adapter = host.deps.agents.registration(record.provider)?.adapter
    if (!adapter?.recapCompaction) {
      throw new Error('Codex compaction recap unsupported')
    }
    const accountHome = (await host.deps.launchAccountHome?.(record)) ?? record.accountHome
    const key = JSON.stringify([
      sessionId,
      itemId,
      locale,
      record.providerHandleChain.at(-1)?.linkId,
      accountHome
    ])
    ctx.signal?.throwIfAborted()
    let request = pending.get(key)
    if (!request) {
      request = adapter
        .recapCompaction({ ...record, accountHome }, locale, AbortSignal.timeout(95_000))
        .finally(() => pending.delete(key))
      pending.set(key, request)
    }
    return { text: await waitForPromiseWithSignal(request, ctx.signal) }
  }
})
