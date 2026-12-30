// Chats whose bot sent `worker_done` this run: the report is final, so the chat may close once
// its turn ends. Kept in memory only; a restart forgets it and the quiet sweep still applies.
const reported = new Set<string>()

/** Notes that the bot running `chatId` reported done. */
export function markBotChatReported(chatId: string): void {
  reported.add(chatId)
}

/** True once per report: whether `chatId` reported done since its turn last ended. */
export function takeBotChatReported(chatId: string): boolean {
  return reported.delete(chatId)
}

export function resetBotChatReportMarks(): void {
  reported.clear()
}
