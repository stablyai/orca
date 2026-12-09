import type { A2aContext, A2aReceipt } from './bot-a2a-store'

const PORTABLE_HISTORY_LIMIT = 96_000

export function portableConversation(
  receipts: readonly A2aReceipt[],
  context: A2aContext
): { user: string; assistant: string }[] {
  const turns = receipts.filter(
    (entry) =>
      entry.contextId === context.id &&
      entry.publicationId === context.publicationId &&
      entry.clientId === context.clientId &&
      entry.reply !== undefined &&
      !entry.error &&
      !entry.inputPruned
  )
  if (turns.some((entry) => entry.input === undefined)) {
    throw new Error('This context predates portable conversation history; start a new context')
  }
  const result: { user: string; assistant: string }[] = []
  let size = 0
  for (const entry of turns.toReversed()) {
    size += entry.input!.length + entry.reply!.length
    if (size > PORTABLE_HISTORY_LIMIT) {
      break
    }
    result.unshift({ user: entry.input!, assistant: entry.reply! })
  }
  return result
}

export function minimizeReceiptInputs(receipts: readonly A2aReceipt[]): A2aReceipt[] {
  const sizes = new Map<string, number>()
  return receipts
    .toReversed()
    .map((entry) => {
      if (entry.error || entry.reply === undefined) {
        return { ...entry, input: undefined }
      }
      const key = JSON.stringify([entry.publicationId, entry.clientId, entry.contextId])
      const size = (sizes.get(key) ?? 0) + (entry.input?.length ?? 0) + entry.reply.length
      sizes.set(key, size)
      return size > PORTABLE_HISTORY_LIMIT && entry.input !== undefined
        ? { ...entry, input: undefined, inputPruned: true }
        : entry
    })
    .toReversed()
}
