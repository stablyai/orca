import { describe, expect, it } from 'vitest'
import {
  BROWSER_PASSWORD_REDACTED,
  scrubBrowserPasswordReply,
  scrubBrowserPasswordText
} from './browser-password-agent-reply-scrub'

// Made up for these tests only.
const PLAIN = 'e2e-Vt9kq-lantern-4417-zz'
// Every character a reply encoding treats specially: quote, backslash, slash, &, <, >, ', %, +, space.
const SPECIAL = `e2e "Q&<x>'/\\%+ 4417`
const R = BROWSER_PASSWORD_REDACTED

function codeUnitEscapes(value: string, upper: boolean): string {
  return [...value]
    .flatMap((ch) => [...Array(ch.length).keys()].map((i) => ch.charCodeAt(i)))
    .map((unit) => {
      const hex = unit.toString(16).padStart(4, '0')
      return `\\u${upper ? hex.toUpperCase() : hex}`
    })
    .join('')
}

describe('scrubBrowserPasswordText', () => {
  it('leaves text alone when nothing was filled or nothing matches', () => {
    expect(scrubBrowserPasswordText('textbox "Password": ••••••••', [])).toBe(
      'textbox "Password": ••••••••'
    )
    expect(scrubBrowserPasswordText('nothing here', [PLAIN])).toBe('nothing here')
  })

  it('replaces the raw value wherever it sits', () => {
    expect(scrubBrowserPasswordText(`textbox "Password" [ref=e4]: ${PLAIN}`, [PLAIN])).toBe(
      `textbox "Password" [ref=e4]: ${R}`
    )
    expect(scrubBrowserPasswordText(`${PLAIN}${PLAIN}`, [PLAIN])).toBe(`${R}${R}`)
  })

  it('replaces JSON escaped copies, nested JSON included', () => {
    const once = JSON.stringify(SPECIAL).slice(1, -1)
    const twice = JSON.stringify(JSON.stringify(SPECIAL)).slice(1, -1)
    expect(once).not.toBe(SPECIAL)
    expect(scrubBrowserPasswordText(`{"v":"${once}"}`, [SPECIAL])).toBe(`{"v":"${R}"}`)
    expect(scrubBrowserPasswordText(twice, [SPECIAL])).toBe(`\\"${R}\\"`)
    // Each character as \uXXXX in either case, an astral character as its surrogate pair.
    const astral = 'e2e-🔑-lantern-4417'
    for (const upper of [false, true]) {
      expect(scrubBrowserPasswordText(`x${codeUnitEscapes(SPECIAL, upper)}y`, [SPECIAL])).toBe(
        `x${R}y`
      )
      expect(scrubBrowserPasswordText(codeUnitEscapes(astral, upper), [astral])).toBe(R)
    }
    // Slash and control characters JSON may escape.
    expect(scrubBrowserPasswordText('a\\/b\\tc\\nd-4417', ['a/b\tc\nd-4417'])).toBe(R)
  })

  it('replaces a control character or \\u escape JSON nested only doubles, and a quote it escapes again', () => {
    // Made up for this test only.
    const value = 'Abcd\tefgh\n"1234\u0001/'
    let copy = value
    for (let depth = 1; depth <= 3; depth++) {
      copy = JSON.stringify(copy).slice(1, -1)
      expect(scrubBrowserPasswordText(`x${copy}y`, [value])).toBe(`x${R}y`)
    }
    // A slash some encoder escaped once, then JSON nested twice, or escaped at every depth.
    const slash = 'abc/defgh-4417'
    expect(scrubBrowserPasswordText('abc\\\\\\\\/defgh-4417', [slash])).toBe(R)
    expect(scrubBrowserPasswordText('abc\\\\\\\\\\\\\\/defgh-4417', [slash])).toBe(R)
  })

  it('replaces URL encoded copies in either hex case, + for a space too', () => {
    const encoded = encodeURIComponent(SPECIAL)
    const form = new URLSearchParams({ p: SPECIAL }).toString().slice(2)
    expect(form).toContain('+')
    for (const copy of [
      encoded,
      encoded.replace(/%[0-9A-F]{2}/g, (byte) => byte.toLowerCase()),
      form,
      encodeURI(SPECIAL)
    ]) {
      expect(scrubBrowserPasswordText(`https://site.test/echo?p=${copy}&n=1`, [SPECIAL])).toBe(
        `https://site.test/echo?p=${R}&n=1`
      )
    }
    const nonAscii = 'pässwörd-4417'
    expect(scrubBrowserPasswordText(encodeURIComponent(nonAscii), [nonAscii])).toBe(R)
  })

  it('replaces HTML entity copies: named, decimal, hex, leading zeros, no semicolon', () => {
    const named = SPECIAL.replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;')
    const decimal = [...SPECIAL].map((ch) => `&#${ch.codePointAt(0)};`).join('')
    const hex = [...SPECIAL].map((ch) => `&#X00${ch.codePointAt(0)!.toString(16)}`).join('')
    const upperNamed = named.replace(/&[a-z]+;/g, (entity) => entity.toUpperCase())
    for (const copy of [named, upperNamed, decimal, hex]) {
      expect(scrubBrowserPasswordText(`<p>${copy}</p>`, [SPECIAL])).toBe(`<p>${R}</p>`)
    }
  })

  it('replaces the C1 number HTML reads as a Windows-1252 character', () => {
    // Made up for this test only.
    const value = 'Pass€1234’x™'
    for (const copy of ['Pass&#128;1234&#146;x&#153;', 'Pass&#x80;1234&#X92x&#x099;']) {
      expect(scrubBrowserPasswordText(`<p>${copy}</p>`, [value])).toBe(`<p>${R}</p>`)
    }
    // &#129; is not remapped: it stays U+0081.
    expect(scrubBrowserPasswordText('Pass&#129;1234&#146;x&#153;', [value])).toBe(
      'Pass&#129;1234&#146;x&#153;'
    )
  })

  it('replaces named references for punctuation and Latin-1 letters', () => {
    const value = 'p@ss!word-é-4417'
    for (const copy of [
      'p&commat;ss&excl;word-&eacute;-4417',
      'p&COMMAT;ss&excl;word-&eacute-4417'
    ]) {
      expect(scrubBrowserPasswordText(`<b>${copy}</b>`, [value])).toBe(`<b>${R}</b>`)
    }
    // &hyphen; is U+2010, not the value's hyphen-minus.
    const other = 'p&commat;ss&excl;word&hyphen;&eacute;-4417'
    expect(scrubBrowserPasswordText(other, [value])).toBe(other)
    const brackets = 'a[b]\\c{d}|e_f`g'
    expect(
      scrubBrowserPasswordText('a&lsqb;b&rbrack;&bsol;c&lcub;d&rcub;&verbar;e&lowbar;f&grave;g', [
        brackets
      ])
    ).toBe(R)
  })

  it('reads a reference to its semicolon, so a value ending in ; is not found in one that ends at it', () => {
    // `&#57;` is just "9": the semicolon belongs to the reference.
    expect(scrubBrowserPasswordText('x&#57;y', ['9;y'])).toBe('x&#57;y')
    expect(scrubBrowserPasswordText('x&#57;;y', ['9;y'])).toBe(`x${R}`)
  })

  it('answers a value of many backslashes against a long run of them', () => {
    // Made up for this test only. Each backslash used to have its own choice of how many to take,
    // so a run could split 8^N ways: 8 of them against 64 ran past the test timeout.
    const cases = [
      { value: `${'\\'.repeat(8)}X`, text: `${'\\'.repeat(64)}Y` },
      { value: `${'\\'.repeat(16)}X`, text: `${'\\'.repeat(128)}Y` },
      { value: `${'\\"'.repeat(12)}X`, text: `${'\\\\\\\\"'.repeat(12)}Y` }
    ]
    for (const { value, text } of cases) {
      expect(scrubBrowserPasswordText(text, [value])).toBe(text)
    }
    // Still found when it is there, at every depth.
    const value = `${'\\'.repeat(16)}X`
    for (const copy of [value, JSON.stringify(value), JSON.stringify(JSON.stringify(value))]) {
      expect(
        scrubBrowserPasswordText(`${'\\'.repeat(5)}${copy.replace(/^"|"$/g, '')}`, [value])
      ).toContain(R)
    }
  })

  it('finds the same copies whether or not the text holds a backslash elsewhere', () => {
    // Made up for this test only: a value with a backslash, in forms that write it without one.
    const value = 'e2e\\Vt9kq-lantern'
    for (const copy of [
      'e2e%5CVt9kq-lantern',
      'e2e&bsol;Vt9kq%2dlantern',
      'e2e&#92;Vt9kq&#x2D;lantern'
    ]) {
      expect(scrubBrowserPasswordText(`a ${copy} b`, [value])).toBe(`a ${R} b`)
      expect(scrubBrowserPasswordText(`a ${copy} b \\n`, [value])).toBe(`a ${R} b \\n`)
    }
    // A JSON copy writes the backslash twice.
    expect(scrubBrowserPasswordText(`a ${JSON.stringify(value)} b`, [value])).toBe(`a "${R}" b`)
  })

  it('replaces a copy that mixes encodings character by character', () => {
    // Raw, URL, JSON and HTML forms of consecutive characters of PLAIN.
    const mixed = `e%32\\u0065&#45;Vt9kq-lantern-4417-zz`
    expect(scrubBrowserPasswordText(`see ${mixed}!`, [PLAIN])).toBe(`see ${R}!`)
  })

  it('replaces base64 copies at any byte alignment, URL-safe alphabet too', () => {
    for (const prefix of ['', 'x', 'xy']) {
      const standard = Buffer.from(`${prefix}${SPECIAL}`).toString('base64')
      const urlSafe = standard.replace(/\+/g, '-').replace(/\//g, '_')
      for (const copy of [standard, urlSafe]) {
        const scrubbed = scrubBrowserPasswordText(`data:${copy}`, [SPECIAL])
        expect(scrubbed).toContain(R)
        // What remains can only be the few characters mixed with the neighbouring bytes.
        expect(scrubbed.length).toBeLessThan(`data:${copy}`.length - 8)
      }
    }
  })

  it('replaces several values, and overlapping copies as one mark', () => {
    const other = 'e2e-Qx3mw-harbor-8820-yy'
    expect(scrubBrowserPasswordText(`${PLAIN} and ${other}`, [PLAIN, other])).toBe(`${R} and ${R}`)
    // Two values overlapping in the text: no tail of the second is left.
    const left = 'abcdefgh-1234'
    const right = 'gh-1234-ijklmnop'
    expect(scrubBrowserPasswordText('>abcdefgh-1234-ijklmnop<', [right, left])).toBe(`>${R}<`)
    // A value inside a longer one leaves no part of the longer one.
    expect(scrubBrowserPasswordText(`[${PLAIN}-tail]`, [`${PLAIN}-tail`, PLAIN])).toBe(`[${R}]`)
    // A repeating value overlapping itself.
    expect(scrubBrowserPasswordText('aaaaaaaaa', ['aaaaaaaa'])).toBe(R)
  })
})

describe('scrubBrowserPasswordReply', () => {
  it('scrubs a change list with the value spread across its entries, keeping the rest', () => {
    const reply = {
      clicked: true,
      changes: [
        {
          kind: 'changed',
          before: 'textbox "Password" [ref=e4]: ••••••••',
          after: `textbox "Password" [ref=e4]: ${PLAIN}`
        },
        `- button "Show password" [ref=e5]\n+ button "Hide password" [ref=e5]\n+ StaticText "${PLAIN}"`,
        { nested: [[{ text: encodeURIComponent(PLAIN) }]] }
      ],
      title: `Signed in as ${PLAIN}`,
      [PLAIN]: 'a page can make it a key',
      count: 3,
      page: { url: 'https://site.test/login' }
    }
    const scrubbed = scrubBrowserPasswordReply(reply, [PLAIN])
    expect(JSON.stringify(scrubbed)).not.toContain('lantern')
    expect(scrubbed).toEqual({
      clicked: true,
      changes: [
        {
          kind: 'changed',
          before: 'textbox "Password" [ref=e4]: ••••••••',
          after: `textbox "Password" [ref=e4]: ${R}`
        },
        `- button "Show password" [ref=e5]\n+ button "Hide password" [ref=e5]\n+ StaticText "${R}"`,
        { nested: [[{ text: R }]] }
      ],
      title: `Signed in as ${R}`,
      [R]: 'a page can make it a key',
      count: 3,
      page: { url: 'https://site.test/login' }
    })
    // Untouched parts keep their identity: nothing is copied that did not change.
    expect(scrubbed.page).toBe(reply.page)
  })

  it('returns the very same value when nothing matches or nothing was filled', () => {
    const reply = { snapshot: 'heading "Welcome"', refs: { e1: { role: 'heading' } } }
    expect(scrubBrowserPasswordReply(reply, [PLAIN])).toBe(reply)
    expect(scrubBrowserPasswordReply(reply, [])).toBe(reply)
  })

  it('scrubs an all-digit value the page logged as a number', () => {
    expect(scrubBrowserPasswordReply({ args: [20261204, 7] }, ['20261204'])).toEqual({
      args: [R, 7]
    })
  })

  it('gives an object met twice the same answer and leaves non-plain objects whole', () => {
    const shared = { text: PLAIN }
    const bytes = Buffer.from(PLAIN)
    const scrubbed = scrubBrowserPasswordReply({ a: shared, b: shared, bytes }, [PLAIN])
    expect(scrubbed.a).toEqual({ text: R })
    expect(scrubbed.b).toBe(scrubbed.a)
    expect(scrubbed.bytes).toBe(bytes)
  })
})
