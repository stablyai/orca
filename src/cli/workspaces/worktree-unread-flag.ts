import { RuntimeClientError } from '../runtime/connection/types'

export function getWorktreeReadFlags(flags: Map<string, string | boolean>): {
  isUnread?: boolean
  acknowledgeAttention?: true
} {
  const unread = flags.get('unread')
  const read = flags.get('read')
  // Why: --read is not a global boolean, so the parser keeps `--read x` as a value.
  if (typeof read === 'string') {
    throw new RuntimeClientError('invalid_argument', '--read does not take a value.')
  }
  if (unread === true && read === true) {
    throw new RuntimeClientError('invalid_argument', 'Choose either --unread or --read, not both.')
  }
  if (unread === true) {
    return { isUnread: true }
  }
  return read === true ? { isUnread: false, acknowledgeAttention: true } : {}
}

export function getWorktreePinFlags(flags: Map<string, string | boolean>): {
  isPinned?: boolean
} {
  const pin = flags.get('pin')
  const unpin = flags.get('unpin')
  if (pin === true && unpin === true) {
    throw new RuntimeClientError('invalid_argument', 'Choose either --pin or --unpin, not both.')
  }
  if (pin === true) {
    return { isPinned: true }
  }
  return unpin === true ? { isPinned: false } : {}
}
