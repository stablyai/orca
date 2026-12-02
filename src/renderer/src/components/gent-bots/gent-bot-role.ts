/** A role chip's words: the SOUL description's opening phrase ("Chief of staff. Keeps my week…" →
 *  "Chief of staff"), as OpenBot shows a short role beside the name. */
export function gentBotRole(description: string | null | undefined): string | null {
  const text = description?.trim()
  if (!text) {
    return null
  }
  const opening = text.split(/(?<=\S)[.:;!?](?:\s|$)|\s[—–-]\s/u, 1)[0].trim()
  return opening || text
}
