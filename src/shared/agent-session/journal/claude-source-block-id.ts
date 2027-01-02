/** A content block's transcript-stable id: what a streamed row and its saved transcript row share. */
export function claudeSourceBlockId(messageId: string, index: number): string {
  return `block:${messageId}:${index}`
}
