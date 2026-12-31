import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { agentSessionAccountHomesEqual } from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { CompactionRecapParams } from '#shared/rpc-contract/structured-agent-session/structured-agent-session-params'
import { isNativeLocalLocation } from '#shared/execution-host/execution-host'
import { projectStructuredItemToNativeChat } from '#shared/agent-session/view/structured-agent-session-projection'
import {
  latestCodexCompactionId,
  CODEX_RECAP_TAIL_LIMIT
} from '#shared/native-chat/transcript/notices/codex-compaction-recap'
import { defineMethod } from '../../../core'
import { requireInstalledStructuredHost } from '../creation/structured-agent-session-gate'

type Recap = { key: string; viewers: number; stop: AbortController; result: Promise<string> }
const pending = new Map<string, Recap>()
type Host = Awaited<ReturnType<typeof requireInstalledStructuredHost>>

async function eligibleSource(host: Host, sessionId: string, itemId: string, signal?: AbortSignal) {
  signal?.throwIfAborted()
  const record = host.deps.store.getRecord(sessionId)
  if (!record || record.provider !== 'codex' || !isNativeLocalLocation(record.location)) {
    throw new Error('Compaction recap unavailable')
  }
  const link = record.providerHandleChain.at(-1)?.linkId
  const account = host.deps.launchAccountHome
    ? await host.deps.launchAccountHome(record, 'identity')
    : record.accountHome
  if (!account || !agentSessionAccountHomesEqual(account, record.accountHome)) {
    throw new Error('The active Codex account has changed')
  }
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
  const work = await host.currentWork(sessionId, { signal })
  signal?.throwIfAborted()
  const current = host.deps.store.getRecord(sessionId)
  if (
    !link ||
    current?.provider !== 'codex' ||
    !isNativeLocalLocation(current.location) ||
    current.providerHandleChain.at(-1)?.linkId !== link ||
    !agentSessionAccountHomesEqual(current.accountHome, account) ||
    work?.working() ||
    latestCodexCompactionId(messages) !== itemId
  ) {
    throw new Error('Compaction recap unavailable')
  }
  return current
}

export const COMPACTION_RECAP_METHOD = defineMethod({
  name: 'agentSession.compactionRecap',
  permission: 'workspace',
  share: 'not-shared',
  callers: { phone: 'execution-host', teammate: 'refused' },
  params: CompactionRecapParams,
  handler: async (
    { sessionId, itemId, locale },
    ctx
  ): Promise<RpcResultByMethod['agentSession.compactionRecap']> => {
    const host = await requireInstalledStructuredHost(ctx, sessionId)
    const record = await eligibleSource(host, sessionId, itemId, ctx.signal)
    const adapter = host.deps.agents.registration(record.provider)?.adapter
    if (!adapter?.recapCompaction) {
      throw new Error('Codex compaction recap unsupported')
    }
    const language = locale.toLowerCase().split('-')[0] === 'fr' ? 'fr' : 'en'
    const link = record.providerHandleChain.at(-1)?.linkId
    const key = JSON.stringify([itemId, language, link, record.accountHome])
    ctx.signal?.throwIfAborted()
    let request = pending.get(sessionId)
    if (request && (request.key !== key || request.stop.signal.aborted)) {
      throw new Error('A different recap is already running for this chat')
    }
    if (!request) {
      const stop = new AbortController()
      const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(95_000)])
      const checkSource = async () => {
        const current = await eligibleSource(host, sessionId, itemId, signal)
        if (
          link !== current.providerHandleChain.at(-1)?.linkId ||
          !agentSessionAccountHomesEqual(current.accountHome, record.accountHome)
        ) {
          throw new Error('The source conversation has changed')
        }
      }
      const result = waitForPromiseWithSignal(
        adapter.recapCompaction(record, language, signal, checkSource),
        signal
      ).finally(() => pending.delete(sessionId))
      request = { key, viewers: 0, stop, result }
      pending.set(sessionId, request)
    }
    request.viewers++
    try {
      return { text: await waitForPromiseWithSignal(request.result, ctx.signal) }
    } finally {
      if (--request.viewers === 0) {
        request.stop.abort()
      }
    }
  }
})
