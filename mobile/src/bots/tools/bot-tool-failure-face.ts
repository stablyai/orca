import type { BotToolProblem } from '../../../../src/shared/bot-tools'
import type { botToolSignInFace } from '../../../../src/shared/bots/bot-tool-sign-in-face'

/** A failed check speaks over the sign-in: a taken name always (signing in can't free it), any
 *  other failure unless a sign-in is due, since signing in may be what fixes it. */
export function botToolFailureWins(
  problem: BotToolProblem | undefined,
  face: ReturnType<typeof botToolSignInFace>
): boolean {
  if (problem?.kind !== 'failed') {
    return false
  }
  return problem.reason === 'nameTaken' || (face !== 'needs-sign-in' && face !== 'sign-in-again')
}
