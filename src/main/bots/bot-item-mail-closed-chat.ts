// Which chat Home's item note names as closed, with a Reopen.

/** The item's chat, when Orca closed it and its mail landed elsewhere (any session of the chat's own
 *  lineage is the chat itself): Home's note names it and offers to reopen it. */
export function itemMailClosedChat(input: {
  /** The chat root of the session the mail landed in. */
  landedRoot: string
  owedChatId: string
  autoClosedAt: number | null
  title: string | null
}): { chatId: string; title: string | null } | undefined {
  return input.landedRoot !== input.owedChatId && input.autoClosedAt !== null
    ? { chatId: input.owedChatId, title: input.title }
    : undefined
}
