import { randomUUID } from 'node:crypto'
import type { ChatMoveCut } from '#shared/agent-session/lifecycle/resume/agent-session-resume-marker'
import type {
  ChatMoveStep,
  ChatMoveStepReply
} from '#shared/rpc-contract/chat-move/chat-move-start'
import type { RpcContext } from '../core'
import { sourceRefusal } from './chat-move-check'
import type { requireInstalledStructuredHost } from './structured-sessions/creation/structured-agent-session-gate'
import { bindStructuredAgentSessionStream } from './structured-sessions/subscriptions/structured-agent-session-status-stream'
type Host = Awaited<ReturnType<typeof requireInstalledStructuredHost>>
type Held = {
  id: string
  cut?: ChatMoveCut
  ending?: Promise<ChatMoveStepReply>
  end: () => Promise<ChatMoveStepReply>
  locking?: Promise<ChatMoveStepReply>
}
export const stopped = new Map<string, Held>()

export async function stopSource(
  ctx: RpcContext,
  host: Host,
  params: Extract<ChatMoveStep, { action: 'stop' }>,
  signal: AbortSignal,
  prior?: ChatMoveCut
): Promise<ChatMoveStepReply> {
  const { sessionId: id, targetSessionId } = params
  if (stopped.has(id)) {
    return { reason: 'busy' }
  }
  const reason = await sourceRefusal(ctx, host, id)
  if (reason) {
    return { reason }
  }
  if (stopped.has(id)) {
    return { reason: 'busy' }
  }
  signal.throwIfAborted()
  const command = host.publishedWork(id)?.toolCommand
  const held: Held = { id: targetSessionId, cut: prior, end: () => (held.ending ??= end()) }
  stopped.set(id, held)
  const stop = host.stopForMove(id, targetSessionId).then((result) => {
    if (result.agent === 'gone') {
      held.cut = result.stopped ? undefined : (result.cut ?? prior)
    }
    return result
  })
  const owner = bindStructuredAgentSessionStream(ctx, `chatMove.stop:${randomUUID()}`, () => {
    void held.end().catch(() => undefined)
  })
  async function end(): Promise<ChatMoveStepReply> {
    try {
      await stop
      await held.locking?.catch(() => undefined)
      if (host.deps.store.chatMove(id)) {
        return { state: 'locked' }
      }
      const { outcome } = await host.continueAfterMove(id, held.cut ?? null, 'here')
      return { state: 'ended', outcome }
    } finally {
      stopped.delete(id)
      owner.close()
    }
  }
  const result = await stop.catch(async (error: unknown) => {
    await held.end().catch(() => undefined)
    throw error
  })
  if (
    result.agent === 'unproven' ||
    (command && result.commands === 'unproven' && result.cut && !params.confirm)
  ) {
    held.cut = undefined
    await held.end()
    return { reason: result.agent === 'unproven' ? 'agent' : 'commands' }
  }
  if (signal.aborted || owner.isClosed()) {
    return held.end()
  }
  return { state: 'stopped' }
}
