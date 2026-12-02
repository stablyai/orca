import { expect, it } from 'vitest'
import {
  browserAttachmentReferencesIn,
  browserAttachmentTokensIn,
  browserAttachmentTokensInBody,
  replaceBrowserAttachmentReferences
} from './browser-attachment-files'
import { nativeChatTextAttachmentParts } from '../../../../../shared/native-chat/attachments/native-chat-text-attachment-references'

const PREFIX = 'orca-browser-file:boundary/'
/** A token whose whole `@` reference, quotes included, is `length` characters long. */
const token = (length: number, quoted: boolean): string =>
  PREFIX + 'x'.repeat(length - PREFIX.length - (quoted ? 3 : 1))

it.each([8192, 8193, 20_000])(
  'names a browser reference of %i characters, quoted or not, wherever a send reads it',
  (length) => {
    const bare = token(length, false)
    const quoted = token(length, true)
    const text = `see @${bare} and @"${quoted}"`
    expect(browserAttachmentTokensIn({ text }).references).toEqual([bare, quoted])
    expect(browserAttachmentTokensInBody({ blocks: [{ type: 'text', text }] }).references).toEqual([
      bare,
      quoted
    ])
    // Ordinary references keep their limit: past it, the text is not read as a path to rewrite.
    expect(
      nativeChatTextAttachmentParts(text, true, () => true).filter((part) => part.path)
    ).toHaveLength(length > 8192 ? 0 : 2)
  }
)

// Earlier `@` spans, quotes and unclosed quotes around a browser reference, short and past the path limit.
const around: [string, (reference: string) => string][] = [
  ["an earlier @'s span", (t) => `@'s note @${t} isn't ready`],
  ['an earlier @" span', (t) => `@"draft @${t} later" and more`],
  ["a quoted @' reference after one", (t) => `@x's @'${t}' it's`],
  ['a quoted @" reference after one', (t) => `@"a @"${t}" b"`],
  ['an unclosed @" at the end', (t) => `see @"${t}`],
  ["an unclosed @' before a space", (t) => `see @'${t} later`],
  ['an unclosed @" before a newline', (t) => `see @"${t}\nnext`]
]
it.each(
  around.flatMap(([name, text]) => [40, 9000].map((length) => [name, length, text] as const))
)(
  'names the browser reference after %s (%i characters), every character kept',
  (_, length, text) => {
    const reference = token(length, false)
    expect(browserAttachmentTokensIn({ text: text(reference) }).references).toEqual([reference])
  }
)

it('reads an escaped quote inside a quoted name as part of it, and a token without "@" as plain text', () => {
  expect(
    browserAttachmentTokensIn({ text: 'see @"orca-browser-file:q/my \\"draft\\".pdf" now' })
      .references
  ).toEqual(['orca-browser-file:q/my "draft".pdf'])
  expect(
    browserAttachmentTokensIn({ text: 'orca-browser-file:q/a.pdf and "orca-browser-file:q/b.pdf"' })
      .references
  ).toEqual([])
})

it('never opens a second reference inside the one before it, and still finds the next', () => {
  // The first name ends in "@" right before its closing quote, and a prefix follows: that is not a reference.
  const first = 'orca-browser-file:o/foo@'
  const text = `@"${first}"orca-browser-file:id/a.txt" then @orca-browser-file:id/b.txt`
  expect(browserAttachmentTokensIn({ text }).references).toEqual([
    first,
    'orca-browser-file:id/b.txt'
  ])
  expect(replaceBrowserAttachmentReferences(text, (token) => `@<${token.slice(-5)}>`)).toBe(
    '@</foo@>orca-browser-file:id/a.txt" then @<b.txt>'
  )
  // An ordinary "@"…"@" span before one: the reference after it is found whole.
  expect(
    browserAttachmentTokensIn({ text: '@"foo@"orca-browser-file:id/a.txt' }).references
  ).toEqual(['orca-browser-file:id/a.txt'])
})

it('rewrites a bare reference ending against a quote only through the token without it, quote kept', () => {
  const token = 'orca-browser-file:id/notes.pdf'
  const stored = (path: string) => (path === token ? '@/paired/notes.pdf' : undefined)
  expect(replaceBrowserAttachmentReferences(`@"draft @${token}" more`, stored)).toBe(
    '@"draft @/paired/notes.pdf" more'
  )
  expect(replaceBrowserAttachmentReferences(`@'draft @${token}'`, stored)).toBe(
    "@'draft @/paired/notes.pdf'"
  )
  // A name that really ends in a quote, or has one inside, is never cut by the scan.
  expect(
    browserAttachmentTokensIn({ text: "@orca-browser-file:id/bob's.pdf now" }).references
  ).toEqual(["orca-browser-file:id/bob's.pdf"])
})

it('tells a closed quoted reference from a bare or unclosed one, and never strips a closed one', () => {
  const token = 'orca-browser-file:id/notes.pdf'
  expect(
    browserAttachmentReferencesIn(`@'${token}"' then @"draft @${token}" and @"${token}`)
  ).toEqual([
    { token: `${token}"`, bare: false },
    { token: `${token}"`, bare: true },
    { token, bare: true }
  ])
  // Only the token without its quote is answered for: a closed reference stays as written.
  const stored = (path: string) => (path === token ? '@/paired/notes.pdf' : undefined)
  expect(replaceBrowserAttachmentReferences(`@'${token}"' x`, stored)).toBe(`@'${token}"' x`)
})
