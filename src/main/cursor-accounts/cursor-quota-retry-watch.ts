import { acpPromptTurnId } from '../acp/timeline/acp-prompt-turns'
import { cursorQuotaRetryPending } from './cursor-quota-retry-state'

/** Live prompts only. History replay never constructs this callback's caller. */
export function watchCursorQuotaRetry(
  agent: string,
  sessionId: string,
  send: { clientMessageId: string; prompt: readonly unknown[] },
  failures: { usageLimited(turn: string): boolean },
  failed = false
): void {
  if (agent !== 'cursor' || process.env.VITEST === 'true') {
    return
  }
  const limited = !failed && failures.usageLimited(acpPromptTurnId(send.clientMessageId))
  if (!limited && !cursorQuotaRetryPending(sessionId)) {
    return
  }
  void import('./cursor-quota-retry')
    .then(({ noteCursorPromptSettled }) =>
      noteCursorPromptSettled({
        sessionId,
        turnKey: send.clientMessageId,
        limited,
        prompt: send.prompt
      })
    )
    .catch(() => {
      console.warn('[cursor-accounts] could not settle a Cursor quota failure')
    })
}
