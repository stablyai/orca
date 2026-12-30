// What the host saves just before the agent gets a message, so nothing the agent does comes first.

const waiting = new Map<string, () => Promise<void>>()

/** `run` must not throw. Returns how to drop it when the message is never handed over. */
export function beforeStructuredAgentSessionDispatch(
  clientMessageId: string,
  run: () => Promise<void>
): () => void {
  waiting.set(clientMessageId, run)
  return () => {
    waiting.delete(clientMessageId)
  }
}

export async function runBeforeStructuredAgentSessionDispatch(
  clientMessageId: string
): Promise<void> {
  const run = waiting.get(clientMessageId)
  waiting.delete(clientMessageId)
  await run?.()
}
