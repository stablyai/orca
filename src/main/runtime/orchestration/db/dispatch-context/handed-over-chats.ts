/** The chats (/clear roots) in a Dispatch's `handed_over_by`. */
export function handedOverChats(stamp: string | null | undefined): string[] {
  const chats: unknown = stamp ? JSON.parse(stamp) : []
  return Array.isArray(chats) ? chats.filter((chat) => typeof chat === 'string') : []
}
