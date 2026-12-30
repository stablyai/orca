// The words WeCom shows, in this host's UI language; a headless host sends the English.
import { translateMain } from '../i18n/main-i18n'

export const WECOM_REPLY_COPY = {
  claimed: 'You are now the owner of this bot in Orca.',
  notStarted: 'That request could not be started. Please try again.',
  unsupported: 'I cannot read that kind of message here yet. Please send text.',
  mediaFailed: 'I could not read the attachment. Please send it again.',
  closing: 'Still working. The answer follows in a new message.',
  working: 'Working…'
} as const

export type WeComReplyCode = keyof typeof WECOM_REPLY_COPY

/** Intent-named ids, so a locale can replace these without touching the connector's logic. */
export function wecomReplyText(code: WeComReplyCode): string {
  return translateMain(`wecom.replies.${code}`, WECOM_REPLY_COPY[code])
}
