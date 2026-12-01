import { acpPromptTurnId } from '../acp/timeline/acp-prompt-turns'
import { cursorQuotaRetryPending } from './cursor-quota-retry-state'

function promptText(prompt: readonly unknown[]): string {
  return prompt
    .flatMap((block) => {
      if (typeof block !== 'object' || block === null || !('type' in block) || !('text' in block)) {
        return []
      }
      return block.type === 'text' && typeof block.text === 'string' ? [block.text] : []
    })
    .join('\n')
    .slice(0, 8000)
}

/** Live prompts only. History replay never constructs this callback's caller. */
export function watchCursorQuotaRetry(
  agent: string,
  sessionId: string,
  send: { clientMessageId: string; prompt: readonly unknown[] },
  failures: { usageLimited(turn: string): boolean }
): void {
  if (agent !== 'cursor' || process.env.VITEST === 'true') {
    return
  }
  const limited = failures.usageLimited(acpPromptTurnId(send.clientMessageId))
  if (!limited && !cursorQuotaRetryPending(sessionId)) {
    return
  }
  void import('./cursor-quota-retry')
    .then(({ noteCursorPromptSettled }) =>
      noteCursorPromptSettled({
        sessionId,
        turnKey: send.clientMessageId,
        limited,
        text: promptText(send.prompt)
      })
    )
    .catch(() => {
      console.warn('[cursor-accounts] could not settle a Cursor quota failure')
    })
}
