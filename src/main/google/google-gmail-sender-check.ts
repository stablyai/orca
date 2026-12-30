// Whether Gmail confirmed that a message came from its From address's domain, and by which check.
import type { GmailSenderCheck } from '#shared/google/google-read-types'
import {
  mailboxAddress,
  namesSeveralMailboxes,
  splitAddresses
} from '#shared/google/email-address-list'
import { escapeRegex } from '#shared/text/regex-escaping'
import type { Message } from './google-gmail-message'

/** The one real From address, or none when the header names several, none, or one that is not ASCII. */
export function senderAddress(from: string): string | undefined {
  // Only plain ASCII addresses are compared; a name may hold any letters.
  const [mailbox, ...others] = splitAddresses(from.replace(/[^\t\r\n -~]/g, '\ufffd'))
  if (!mailbox || others.length > 0 || namesSeveralMailboxes(mailbox)) {
    return undefined
  }
  const address = mailboxAddress(mailbox)
  return address?.includes('\ufffd') ? undefined : (address ?? undefined)
}

/** Gmail's verdict: DMARC, or without one a DKIM signature of exactly the From domain. */
export function gmailSenderCheck(message: Message): GmailSenderCheck | null {
  const valuesOf = (name: string) =>
    (message.payload?.headers ?? []).flatMap((entry) =>
      entry.name.toLowerCase() === name ? [entry.value] : []
    )
  const [from, ...otherFroms] = valuesOf('from')
  const address = from && otherFroms.length === 0 ? senderAddress(from) : undefined
  // Gmail puts its own results on top; any below came with the message.
  const [results] = valuesOf('authentication-results')
  if (!address || !results || /[^\t\r\n -~]/.test(results)) {
    return null
  }
  // Quoted text and comments are not results; a header with an unusual one is not read at all.
  const bare = results.toLowerCase().replace(/"[^"\\]*"|\([^()"\\]*\)/g, '_')
  const [server, ...parts] = bare.split(';').map((part) => part.trim())
  if (server !== 'mx.google.com' || /["()\\]/.test(bare)) {
    return null
  }
  const domain = address.slice(address.lastIndexOf('@') + 1)
  const names = (part: string, field: string) =>
    new RegExp(`\\s${field}${escapeRegex(domain)}(?:\\s|$)`).test(part)
  const dmarc = parts.filter((part) => part.startsWith('dmarc='))
  if (dmarc.length > 1 || dmarc.some((part) => !names(part, 'header\\.from='))) {
    return null
  }
  if (dmarc.some((part) => /^dmarc=pass\s/.test(part))) {
    return { by: 'dmarc', domain }
  }
  // The whole part must read as one signer and then its other fields.
  const signed = new RegExp(
    `^dkim=pass(?:\\s+_)?\\s+header\\.(?:i=[^\\s@]*@|d=)${escapeRegex(domain)}(?:\\s+header\\.(?!i=|d=)[a-z]+=[^\\s@]+)*$`
  )
  return parts.some((part) => signed.test(part)) &&
    !dmarc.some((part) => part.startsWith('dmarc=fail'))
    ? { by: 'dkim', domain }
    : null
}
