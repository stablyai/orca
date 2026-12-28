/** What an opened tool run is remembered by; a diff reveal opens it under its own request. */
export function nativeChatToolRunDisclosureKey(
  disclosureId: string,
  expandSignal: boolean,
  revealRequestId?: number
): string {
  return `run:${disclosureId}:${expandSignal}:${revealRequestId ?? '-'}`
}

/** What an opened fold of bot updates is remembered by, its members' measurements too. */
export function nativeChatBotFoldDisclosureKey(foldKey: string): string {
  return `bot-fold:${foldKey}`
}
