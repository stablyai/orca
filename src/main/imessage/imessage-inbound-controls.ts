export const IMESSAGE_CHOICE = /^([12]) ([A-F0-9]{6})$/i

export function isIMessageStop(text: string): boolean {
  return /^stop$/i.test(text.trim())
}
