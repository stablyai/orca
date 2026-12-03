import { pairedServerName } from '@/lib/agent-session/open/paired-server-open'
import { callStructuredSessionParty } from '@/lib/agent-session/open/structured-session-restore'
import { botTarget, type BotOnHost } from '@/lib/bot-hosts'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

export type BotItemQuickReplyRecipient = {
  kind: 'assignment' | 'original'
  sessionId: string
  target: RuntimeClientTarget
}

export function sameBotItemQuickReplyRecipient(
  before: BotItemQuickReplyRecipient,
  after: BotItemQuickReplyRecipient
): boolean {
  return (
    before.kind === after.kind &&
    before.sessionId === after.sessionId &&
    (before.target.kind === 'local'
      ? after.target.kind === 'local'
      : after.target.kind === 'environment' &&
        before.target.environmentId === after.target.environmentId)
  )
}

export async function locateBotItemQuickReplyRecipient(input: {
  bot: BotOnHost
  dispatchId: string
  dispatchUnavailable: boolean
  originalSessionId: string | undefined
  signal: AbortSignal
}): Promise<BotItemQuickReplyRecipient | 'unavailable' | 'unverified'> {
  try {
    const owner = botTarget(input.bot)
    let target = owner
    const locate = (host: RuntimeClientTarget) =>
      callStructuredSessionParty(
        host,
        'orchestration.partyLocation',
        `dispatch:${input.dispatchId}`,
        [],
        {
          admissionSignal: input.signal
        }
      )
    let result = await locate(owner)
    if (result.pairedServer) {
      if (owner.kind !== 'local' || !pairedServerName(result.pairedServer)) {
        return 'unverified'
      }
      target = { kind: 'environment', environmentId: result.pairedServer }
      result = await locate(target)
      if (result.pairedServer) {
        return 'unverified'
      }
    }
    if (result.location?.kind === 'chat' && !result.location.sessionId.startsWith('bot-group-')) {
      return { kind: 'assignment', sessionId: result.location.sessionId, target }
    }
    // An unreadable host is not evidence that the assignment has no chat.
    if (!result.location && !result.lost && (target !== owner || !input.dispatchUnavailable)) {
      return 'unverified'
    }
    return input.originalSessionId && !input.originalSessionId.startsWith('bot-group-')
      ? { kind: 'original', sessionId: input.originalSessionId, target: owner }
      : 'unavailable'
  } catch {
    return 'unverified'
  }
}
