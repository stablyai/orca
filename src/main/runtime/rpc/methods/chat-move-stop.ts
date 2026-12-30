import { isStructuredAgentSessionCommandTurnId } from '#shared/agent-session/view/structured-agent-session-command-turn-identity'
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
export type Held = {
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
  const work = await host.currentWork(id, { signal })
  if (isStructuredAgentSessionCommandTurnId(work?.activeTurnId() ?? '')) {
    return { reason: 'command' }
  }
  if (stopped.has(id)) {
    return { reason: 'busy' }
  }
  signal.throwIfAborted()
  const command = host.publishedWork(id)?.toolCommand
  const held: Held = { id: targetSessionId, cut: prior, end: () => (held.ending ??= end()) }
  stopped.set(id, held)
  const stop = host.stopForMove(id, targetSessionId).then((result) => {
    const reason =
      result.agent === 'unproven'
        ? 'agent'
        : command && result.commands === 'unproven' && result.cut && !params.confirm
          ? 'commands'
          : undefined
    held.cut =
      !reason && result.agent === 'gone' && !result.stopped ? (result.cut ?? prior) : undefined
    return reason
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
  const refusal = await stop.catch(async (error: unknown) => {
    await held.end().catch(() => undefined)
    throw error
  })
  if (refusal) {
    await held.end()
    return { reason: refusal }
  }
  if (signal.aborted || owner.isClosed()) {
    return held.end()
  }
  return { state: 'stopped' }
}
