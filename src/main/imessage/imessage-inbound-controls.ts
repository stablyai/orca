export const IMESSAGE_CHOICE = /^([12]) ([A-F0-9]{6})$/i

// A missing control row is reserved for requests saved before the queue recorded priorities.
export function iMessagePriority(text: string): number {
  return isIMessageStop(text) ? 1 : IMESSAGE_CHOICE.test(text) ? 0 : -1
}

export function isIMessageStop(text: string): boolean {
  return /^stop$/i.test(text.trim())
}
