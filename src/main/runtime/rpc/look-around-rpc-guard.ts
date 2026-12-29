import {
  LOOK_AROUND_REFUSAL,
  lookAroundOrchestrationAllowed,
  REPLY_ONLY_REFUSAL
} from '../../bots/bot-look-around-policy'
import type { BotLookAroundStore } from '../../bots/look-around/bot-look-around-store'
import { InvalidArgumentError } from './core'

/** Posts whose own handlers don't refuse a look-around run. */
const POSTS_REFUSED_HERE: ReadonlySet<string> = new Set([
  'connector.postOwner',
  'connector.reply',
  'ownerMessages.add',
  'ownerMessages.update',
  'ownerMessages.remove'
])

/** A look-around run may only read: no workers, runs, messages or posts. A tidy-up run calls
 *  nothing: its inputs are all in its prompt. */
export function assertLookAroundMayCall(
  // Runtime test fakes may omit the store.
  runtime: {
    parts?: { bots?: { lookAround?: Pick<BotLookAroundStore, 'botOfLook' | 'botOfTidyUp'> } }
  },
  request: { method: string; orchestrationCompatibilityEvidence?: { agentSessionId?: string } },
  pairedDeviceId: string | undefined,
  params?: unknown
): void {
  if (pairedDeviceId !== undefined) {
    return
  }
  const sessionId = request.orchestrationCompatibilityEvidence?.agentSessionId
  const caller =
    typeof params === 'object' && params !== null && 'callerSessionId' in params
      ? params.callerSessionId
      : undefined
  for (const id of [sessionId, caller]) {
    if (typeof id !== 'string' || !id) {
      continue
    }
    if (runtime.parts?.bots?.lookAround?.botOfTidyUp(id)) {
      throw new InvalidArgumentError(REPLY_ONLY_REFUSAL)
    }
    if (writes(request.method) && runtime.parts?.bots?.lookAround?.botOfLook(id)) {
      throw new InvalidArgumentError(LOOK_AROUND_REFUSAL)
    }
  }
}

function writes(method: string): boolean {
  return (
    POSTS_REFUSED_HERE.has(method) ||
    (method.startsWith('orchestration.') && !lookAroundOrchestrationAllowed(method))
  )
}
