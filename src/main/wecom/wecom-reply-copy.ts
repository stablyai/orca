// The words WeCom shows, in this host's UI language; a headless host sends the English.
import { translateMain } from '../i18n/main-i18n'

export type WeComReplyCode =
  | 'claimed'
  | 'notStarted'
  | 'unsupported'
  | 'mediaFailed'
  | 'closing'
  | 'working'

/** Literal ids and English defaults, so the localization collector can extract and sync them. */
export function wecomReplyText(code: WeComReplyCode): string {
  switch (code) {
    case 'claimed':
      return translateMain('wecom.replies.claimed', 'You are now the owner of this bot in Orca.')
    case 'notStarted':
      return translateMain(
        'wecom.replies.notStarted',
        'That request could not be started. Please try again.'
      )
    case 'unsupported':
      return translateMain(
        'wecom.replies.unsupported',
        'I cannot read that kind of message here yet. Please send text.'
      )
    case 'mediaFailed':
      return translateMain(
        'wecom.replies.mediaFailed',
        'I could not read the attachment. Please send it again.'
      )
    case 'closing':
      return translateMain(
        'wecom.replies.closing',
        'Still working. The answer follows in a new message.'
      )
    case 'working':
      return translateMain('wecom.replies.working', 'Working…')
  }
}
