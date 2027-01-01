import { OWNER_TEXT_MAX_LENGTH } from '#shared/plugins/workers/plugin-chat-protocol'
import { toSafeDisplayLine } from '#shared/text/display-text-safety'
import { escapeRegex } from '#shared/text/regex-escaping'
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'

/** Below this a secret is found in ordinary words, and cutting it out would show what it is. */
const SECRET_MIN_LENGTH = 4

/**
 * Takes the login's secrets out of a plugin's text and shortens it. Chat libraries like to put the
 * address they called, with the token in it, into their errors.
 */
export function createOwnerText(secretValues: readonly string[]): (text: string) => string {
  const forms = formsOf(secretValues)
  const short = forms.filter((form) => form.length < SECRET_MIN_LENGTH)
  const pattern = new RegExp(
    forms
      .toSorted((a, b) => b.length - a.length)
      .map(escapeRegex)
      .join('|') || '(?!)',
    'g'
  )
  return (text) => {
    if (short.some((form) => text.includes(form))) {
      return 'The plugin reported a problem. Its text is left out, because it may contain a secret.'
    }
    const kept = sliceAtCodeUnitLimit(text, OWNER_TEXT_MAX_LENGTH)
    let shown = ''
    let end = 0
    for (const { 0: secret, index } of text.matchAll(pattern)) {
      if (index >= kept.length) {
        break
      }
      shown += `${kept.slice(end, index)}[hidden]`
      end = index + secret.length
    }
    // Last, so that a secret is found as it was written.
    return sliceAtCodeUnitLimit(toSafeDisplayLine(shown + kept.slice(end)), OWNER_TEXT_MAX_LENGTH)
  }
}

/** For a link, which must stay as it is. */
export const holdsSecret = (secretValues: readonly string[], link: string): boolean =>
  formsOf(secretValues).some((form) => link.includes(form))

/** For a code of a few signs. A short secret is found in any of them, so it counts only as a part. */
export const isSecretCode = (secretValues: readonly string[], text: string): boolean =>
  formsOf(secretValues).some((form) =>
    form.length >= SECRET_MIN_LENGTH
      ? text.includes(form)
      : new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegex(form)}(?![\\p{L}\\p{N}])`, 'u').test(text)
  )

function formsOf(secretValues: readonly string[]): string[] {
  const secrets = secretValues.map((value) => value.trim().toWellFormed()).filter(Boolean)
  return [...new Set(secrets.flatMap(writtenForms))].filter(Boolean)
}

/** As it is, and as each way of building an address writes it; they escape different characters. */
function writtenForms(secret: string): string[] {
  const address = new URL('https://chat.invalid')
  address.password = secret
  // Part by part behind a sign, else "." and ".." take the parts beside them away.
  const path = secret.split(/[/\\]/).map((part) => {
    address.pathname = `/_${part}`
    return address.pathname.slice('/_'.length)
  })
  const query = new URLSearchParams([['', secret]]).toString().slice('='.length)
  return [secret, encodeURIComponent(secret), query, address.password, path.join('/')]
}
