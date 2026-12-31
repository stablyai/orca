// The two computers of a move as the one driving it reaches them: this one directly, a paired server
// over its pairing.
import type { BotMoveProblem } from '#shared/bots/moving/bot-move'
import type { BotMovePeerInput } from '#shared/bots/moving/bot-move-params'
import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import { hasRuntimeRpcErrorCode } from '#shared/remote-runtime/rpc/runtime-rpc-error-code'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import {
  BotMovePeerAnswerSchema,
  BotMovePeerReplies,
  type BotMovePeerReply
} from './bot-move-peer-replies'
import { BotMoveRefusal } from './bot-move-refusal'

const CALL_TIMEOUT_MS = 60_000

/** The other Orca doesn't know these calls, or answers them another way. */
export class BotMoveOutdated extends BotMoveRefusal {
  constructor() {
    super('Update Orca on both computers, then try again.')
  }
}

export async function askBotMovePeer<Input extends BotMovePeerInput>(
  runtime: OrcaRuntimeService,
  computer: string | null,
  input: Input
): Promise<BotMovePeerReply<Input['action']>> {
  const answer = BotMovePeerAnswerSchema.safeParse(await call(runtime, computer, input))
  if (!answer.success) {
    throw new BotMoveOutdated()
  }
  if ('refused' in answer.data) {
    throw new BotMoveRefusal(answer.data.refused)
  }
  const value = BotMovePeerReplies.shape[input.action].safeParse(answer.data.value)
  if (!value.success) {
    throw new BotMoveOutdated()
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: parsed just above by this action's own schema; TypeScript can't follow the generic key.
  return value.data as BotMovePeerReply<Input['action']>
}

async function call(
  runtime: OrcaRuntimeService,
  computer: string | null,
  input: BotMovePeerInput
): Promise<unknown> {
  if (computer === null) {
    return (await import('./bot-move-peer')).answerBotMovePeer(runtime, input)
  }
  try {
    return await runtime.parts.orchestration.callOrchestrationWorkerServer(
      computer,
      'bots.move.peer',
      input,
      CALL_TIMEOUT_MS
    )
  } catch (error) {
    if (
      isMethodMissing(error, HOSTS_BEFORE.v1_4_330) ||
      hasRuntimeRpcErrorCode(error, 'invalid_argument')
    ) {
      throw new BotMoveOutdated()
    }
    throw error
  }
}

export function botMoveProblemOf(error: unknown, side: BotMoveProblem['side']): BotMoveProblem {
  return { code: error instanceof BotMoveOutdated ? 'outdated' : 'unreachable', side }
}
