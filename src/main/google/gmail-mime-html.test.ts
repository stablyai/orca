import { describe, expect, it, vi } from 'vitest'
import type { RpcContext } from '../runtime/rpc/core'
import type { GoogleApi } from './google-api-client'
import type { Message } from './google-gmail-message'
import { buildMimeMessage, type MimeDraft } from './gmail-mime-message'
import {
  appendHtmlFragment,
  escapeHtml,
  forwardedHtml,
  quotedHtml,
  withAskedByHtml
} from './gmail-html-body'
import { GOOGLE_WRITE_METHODS } from '../runtime/rpc/methods/google-write'

const hoisted = vi.hoisted(() => {
  const uploaded: string[] = []
  return {
    askedBy: vi.fn<() => Promise<string | null>>(async () => null),
    uploaded
  }
})

vi.mock('../runtime/rpc/google-caller-api', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  googleApiForCaller: async (): Promise<GoogleApi> => ({
    email: 'owner@example.com',
    get: async () => {
      throw new Error('Unexpected get')
    },
    find: async () => null,
    send: async (_service, write, read) => {
      hoisted.uploaded.push(String(write.raw?.body ?? ''))
      const value = read({
        id: 'draft-1',
        message: { id: 'msg-1', threadId: 'thread-1' }
      })
      if (value === null) {
        throw new Error('Unexpected response')
      }
      return value
    },
    bytes: async () => new Uint8Array()
  }),
  googleWriteAskedBy: hoisted.askedBy
}))

const baseDraft: MimeDraft = {
  to: ['recipient@example.com'],
  cc: [],
  bcc: [],
  subject: 'Status update',
  attachments: []
}

function decodeBase64Part(part: string): string {
  const split = part.indexOf('\r\n\r\n')
  const encoded = split === -1 ? '' : part.slice(split + 4).replace(/\r\n/g, '')
  return Buffer.from(encoded, 'base64').toString('utf-8')
}

function splitMultipart(mime: string, boundary: string): string[] {
  const delimiter = `--${boundary}`
  const segments = mime.split(delimiter)
  return segments.slice(1, -1).map((segment) => segment.replace(/^\r\n/, '').replace(/\r\n$/, ''))
}

describe('buildMimeMessage HTML and multipart/alternative support', () => {
  it('builds a single-part text/html message with UTF-8 base64 encoding', () => {
    const html = '<p>Quarterly update — €42 &amp; 🚀</p>\n<p>Second line</p>'
    const raw = buildMimeMessage({ ...baseDraft, html }, 'b1')

    expect(raw).toContain('Content-Type: text/html; charset="UTF-8"\r\n')
    expect(raw).toContain('Content-Transfer-Encoding: base64\r\n')
    expect(raw).not.toContain('text/plain')
    expect(raw).not.toContain('multipart/')
    expect(decodeBase64Part(raw)).toBe(html.replace(/\n/g, '\r\n'))
  })

  it('wraps text/html with attachments in multipart/mixed', () => {
    const html = '<p>See attached report.</p>'
    const raw = buildMimeMessage(
      {
        ...baseDraft,
        html,
        attachments: [{ name: 'report.txt', type: 'text/plain', data: Buffer.from('file-bytes') }]
      },
      'mix1'
    )

    expect(raw).toContain('Content-Type: multipart/mixed; boundary="mix1"\r\n')
    const parts = splitMultipart(raw, 'mix1')
    expect(parts).toHaveLength(2)
    expect(parts[0]).toContain('Content-Type: text/html; charset="UTF-8"')
    expect(decodeBase64Part(parts[0] ?? '')).toBe(html)
    expect(parts[1]).toContain('Content-Disposition: attachment; filename="report.txt"')
    expect(decodeBase64Part(parts[1] ?? '')).toBe('file-bytes')
  })

  it('builds multipart/alternative with text/plain first and text/html second', () => {
    const body = 'Plain fallback — €42'
    const html = '<p>Rich <b>HTML</b> — €42</p>'
    const raw = buildMimeMessage({ ...baseDraft, body, html }, 'altbound')

    expect(raw).toContain('Content-Type: multipart/alternative; boundary="altbound"\r\n')
    const parts = splitMultipart(raw, 'altbound')
    expect(parts).toHaveLength(2)
    expect(parts[0]).toContain('Content-Type: text/plain; charset="UTF-8"')
    expect(decodeBase64Part(parts[0] ?? '')).toBe(body)
    expect(parts[1]).toContain('Content-Type: text/html; charset="UTF-8"')
    expect(decodeBase64Part(parts[1] ?? '')).toBe(html)
    expect(raw.indexOf('text/plain')).toBeLessThan(raw.indexOf('text/html'))
  })

  it.each([
    ['regular boundary', 'seed123', 'alt-seed123'],
    ['alt-prefixed boundary', 'alt-seed123', 'inner-alt-seed123']
  ])(
    'nests multipart/alternative inside multipart/mixed with non-prefix boundaries (%s)',
    (_label, outer, expectedInner) => {
      const raw = buildMimeMessage(
        {
          ...baseDraft,
          body: 'Plain text',
          html: '<p>HTML text</p>',
          attachments: [{ name: 'a.pdf', data: Buffer.from('PDF') }]
        },
        outer
      )

      expect(outer.startsWith(expectedInner)).toBe(false)
      expect(expectedInner.startsWith(outer)).toBe(false)
      expect(raw).toContain(`Content-Type: multipart/mixed; boundary="${outer}"\r\n`)
      const outerParts = splitMultipart(raw, outer)
      expect(outerParts).toHaveLength(2)
      expect(outerParts[0]).toContain(
        `Content-Type: multipart/alternative; boundary="${expectedInner}"`
      )
      const altParts = splitMultipart(outerParts[0] ?? '', expectedInner)
      expect(altParts).toHaveLength(2)
      expect(altParts[0]).toContain('Content-Type: text/plain; charset="UTF-8"')
      expect(decodeBase64Part(altParts[0] ?? '')).toBe('Plain text')
      expect(altParts[1]).toContain('Content-Type: text/html; charset="UTF-8"')
      expect(decodeBase64Part(altParts[1] ?? '')).toBe('<p>HTML text</p>')
      expect(outerParts[1]).toContain('filename="a.pdf"')
      expect(decodeBase64Part(outerParts[1] ?? '')).toBe('PDF')
    }
  )
})

describe('gmail-html-body helpers', () => {
  it('escapes HTML special characters', () => {
    expect(escapeHtml(`A & B <script>"hi" 'there'</script>`)).toBe(
      'A &amp; B &lt;script&gt;&quot;hi&quot; &#39;there&#39;&lt;/script&gt;'
    )
  })

  it('inserts fragments before the last closing </body> tag or appends when absent', () => {
    expect(appendHtmlFragment('<p>Hello</p>', '<p>Footer</p>')).toBe('<p>Hello</p>\n<p>Footer</p>')
    expect(appendHtmlFragment('<html><body><p>Hello</p></BODY ></html>', '<p>Footer</p>')).toBe(
      '<html><body><p>Hello</p>\n<p>Footer</p>\n</BODY ></html>'
    )
    expect(appendHtmlFragment('<body><p>Literal </body></p></body>', '<p>Footer</p>')).toBe(
      '<body><p>Literal </body></p>\n<p>Footer</p>\n</body>'
    )
  })

  it('ignores </body> inside HTML comments (closed, unclosed, or comment-only)', () => {
    const trailingComment = '<body>Hello</body><!-- template marker: </body> -->'
    expect(appendHtmlFragment(trailingComment, '<p>Footer</p>')).toBe(
      '<body>Hello\n<p>Footer</p>\n</body><!-- template marker: </body> -->'
    )
    expect(withAskedByHtml(trailingComment, 'asked by Ada via Scout')).toBe(
      '<body>Hello\n<p>asked by Ada via Scout</p>\n</body><!-- template marker: </body> -->'
    )
    expect(appendHtmlFragment('<body>Hello</body><!-- </body>', '<p>Footer</p>')).toBe(
      '<body>Hello\n<p>Footer</p>\n</body><!-- </body>'
    )
    expect(appendHtmlFragment('<p>Hello</p><!-- </body> -->', '<p>Footer</p>')).toBe(
      '<p>Hello</p><!-- </body> -->\n<p>Footer</p>'
    )
  })

  it('ignores </body> and > inside quoted attributes without misparsing unquoted apostrophes', () => {
    expect(
      appendHtmlFragment('<div data-x="a > b" data-end="</body>">Hi</div>', '<p>Footer</p>')
    ).toBe('<div data-x="a > b" data-end="</body>">Hi</div>\n<p>Footer</p>')
    expect(
      appendHtmlFragment(
        '<body><div data-note=it\'s data-end="</body>">Hi</div></body>',
        '<p>Footer</p>'
      )
    ).toBe('<body><div data-note=it\'s data-end="</body>">Hi</div>\n<p>Footer</p>\n</body>')
  })

  it('ignores </body> inside raw-text, plaintext, and script elements and handles foreign self-closing tags', () => {
    expect(appendHtmlFragment('<script>const s = "</body>";</script>', '<p>Footer</p>')).toBe(
      '<script>const s = "</body>";</script>\n<p>Footer</p>'
    )
    expect(appendHtmlFragment('<style>/* </body> */</style>', '<p>Footer</p>')).toBe(
      '<style>/* </body> */</style>\n<p>Footer</p>'
    )
    expect(appendHtmlFragment('<textarea></body></textarea>', '<p>Footer</p>')).toBe(
      '<textarea></body></textarea>\n<p>Footer</p>'
    )
    expect(appendHtmlFragment('<title></body></title>', '<p>Footer</p>')).toBe(
      '<title></body></title>\n<p>Footer</p>'
    )
    expect(appendHtmlFragment('<xmp>Example </body></xmp>', '<p>Footer</p>')).toBe(
      '<xmp>Example </body></xmp>\n<p>Footer</p>'
    )
    expect(appendHtmlFragment('<iframe srcdoc="x"></body></iframe>', '<p>Footer</p>')).toBe(
      '<iframe srcdoc="x"></body></iframe>\n<p>Footer</p>'
    )
    expect(appendHtmlFragment('<noembed></body></noembed>', '<p>Footer</p>')).toBe(
      '<noembed></body></noembed>\n<p>Footer</p>'
    )
    expect(appendHtmlFragment('<noframes></body></noframes>', '<p>Footer</p>')).toBe(
      '<noframes></body></noframes>\n<p>Footer</p>'
    )
    expect(appendHtmlFragment('<noscript></body></noscript>', '<p>Footer</p>')).toBe(
      '<noscript></body></noscript>\n<p>Footer</p>'
    )
    expect(appendHtmlFragment('<p>Hi</p><plaintext></body>', '<p>Footer</p>')).toBe(
      '<p>Hi</p>\n<p>Footer</p>\n<plaintext></body>'
    )
    expect(appendHtmlFragment('<title/>Literal </body></title>', '<p>Footer</p>')).toBe(
      '<title/>Literal </body></title>\n<p>Footer</p>'
    )
    expect(appendHtmlFragment('<textarea/>Literal </body></textarea>', '<p>Footer</p>')).toBe(
      '<textarea/>Literal </body></textarea>\n<p>Footer</p>'
    )
    expect(appendHtmlFragment('<svg><title/></svg><body>Hi</body>', '<p>Footer</p>')).toBe(
      '<svg><title/></svg><body>Hi\n<p>Footer</p>\n</body>'
    )
  })

  it('matches HTML5 raw-text end tags, script escaped states, abrupt comments, CDATA, templates, malformed end tags, and unclosed markup', () => {
    expect(appendHtmlFragment('<textarea>Hi</textarea/></body><!-- tail', '<p>Footer</p>')).toBe(
      '<textarea>Hi</textarea/>\n<p>Footer</p>\n</body><!-- tail'
    )
    expect(appendHtmlFragment('<textarea>Hi</textarea data-x="1"></body>', '<p>Footer</p>')).toBe(
      '<textarea>Hi</textarea data-x="1">\n<p>Footer</p>\n</body>'
    )
    expect(appendHtmlFragment('<textarea>Hi</textareax></body></textarea>', '<p>Footer</p>')).toBe(
      '<textarea>Hi</textareax></body></textarea>\n<p>Footer</p>'
    )

    expect(
      appendHtmlFragment('<script><!--<script></script></body>--></script>', '<p>Footer</p>')
    ).toBe('<script><!--<script></script></body>--></script>\n<p>Footer</p>')
    expect(appendHtmlFragment('<script><!--</script><body>Hi</body>', '<p>Footer</p>')).toBe(
      '<script><!--</script><body>Hi\n<p>Footer</p>\n</body>'
    )

    expect(appendHtmlFragment('<body><!-->Hi</body><!-- tail', '<p>Footer</p>')).toBe(
      '<body><!-->Hi\n<p>Footer</p>\n</body><!-- tail'
    )
    expect(appendHtmlFragment('<body><!--->Hi</body><!-- tail', '<p>Footer</p>')).toBe(
      '<body><!--->Hi\n<p>Footer</p>\n</body><!-- tail'
    )
    expect(appendHtmlFragment('<body><!-- </body> --!>Hi</body>', '<p>Footer</p>')).toBe(
      '<body><!-- </body> --!>Hi\n<p>Footer</p>\n</body>'
    )

    expect(appendHtmlFragment('<body><p>Hi</p><![CDATA[ x ></body>', '<p>Footer</p>')).toBe(
      '<body><p>Hi</p><![CDATA[ x >\n<p>Footer</p>\n</body>'
    )
    expect(appendHtmlFragment('<body><![CDATA[ x <b>hi</body> ]]>', '<p>Footer</p>')).toBe(
      '<body><![CDATA[ x <b>hi\n<p>Footer</p>\n</body> ]]>'
    )
    expect(
      appendHtmlFragment('<body><svg><![CDATA[ </body> ]]></svg></body>', '<p>Footer</p>')
    ).toBe('<body><svg><![CDATA[ </body> ]]></svg>\n<p>Footer</p>\n</body>')

    expect(appendHtmlFragment('<p>Hi</p><template></body></template>', '<p>Footer</p>')).toBe(
      '<p>Hi</p><template></body></template>\n<p>Footer</p>'
    )
    expect(
      appendHtmlFragment(
        '<body><p>Hi</p><template><template></body></template></body></template></body>',
        '<p>Footer</p>'
      )
    ).toBe(
      '<body><p>Hi</p><template><template></body></template></body></template>\n<p>Footer</p>\n</body>'
    )

    expect(
      appendHtmlFragment('<body><p>Hi</p></div data-x="</body>"></body>', '<p>Footer</p>')
    ).toBe('<body><p>Hi</p></div data-x="</body>">\n<p>Footer</p>\n</body>')
    expect(appendHtmlFragment('<p>Hi</p></div data-x="</body>">', '<p>Footer</p>')).toBe(
      '<p>Hi</p></div data-x="</body>">\n<p>Footer</p>'
    )

    expect(appendHtmlFragment('<p>Hi</p><!-- tail', '<p>Footer</p>')).toBe(
      '<p>Hi</p>\n<p>Footer</p>\n<!-- tail'
    )
    expect(appendHtmlFragment('<p>Hi</p><div title="open', '<p>Footer</p>')).toBe(
      '<p>Hi</p>\n<p>Footer</p>\n<div title="open'
    )
  })

  it('adds XSS-escaped asked-by attribution idempotently', () => {
    const line = 'asked by Alice <img src=x> & Bob via Scout'
    const once = withAskedByHtml('<html><body><p>Draft</p></body></html>', line)
    expect(once).toBe(
      '<html><body><p>Draft</p>\n<p>asked by Alice &lt;img src=x&gt; &amp; Bob via Scout</p>\n</body></html>'
    )
    expect(withAskedByHtml(once, line)).toBe(once)
    expect(withAskedByHtml('<p>ASKED BY CAROL VIA SCOUT</p>', 'asked by Carol via Scout')).toBe(
      '<p>ASKED BY CAROL VIA SCOUT</p>'
    )
    expect(withAskedByHtml('<p>Draft</p>', null)).toBe('<p>Draft</p>')
  })

  it('appends visible asked-by attribution when text only appears in hidden, non-root, head, template, or comment markup', () => {
    const line = 'asked by Ada via Scout'
    const expectedFooter = '<p>asked by Ada via Scout</p>'

    expect(withAskedByHtml('<template>asked by Ada via Scout</template>', line)).toBe(
      `<template>asked by Ada via Scout</template>\n${expectedFooter}`
    )
    expect(withAskedByHtml('<template><p>asked by Ada via Scout</p></template>', line)).toBe(
      `<template><p>asked by Ada via Scout</p></template>\n${expectedFooter}`
    )
    expect(withAskedByHtml('<p hidden>asked by Ada via Scout</p>', line)).toBe(
      `<p hidden>asked by Ada via Scout</p>\n${expectedFooter}`
    )
    expect(withAskedByHtml('<p style="display:none">asked by Ada via Scout</p>', line)).toBe(
      `<p style="display:none">asked by Ada via Scout</p>\n${expectedFooter}`
    )
    expect(
      withAskedByHtml('<div style="display:none"><p>asked by Ada via Scout</p></div>', line)
    ).toBe(`<div style="display:none"><p>asked by Ada via Scout</p></div>\n${expectedFooter}`)
    expect(
      withAskedByHtml(
        '<head><title>asked by Ada via Scout</title></head><body><p>Draft</p></body>',
        line
      )
    ).toBe(
      `<head><title>asked by Ada via Scout</title></head><body><p>Draft</p>\n${expectedFooter}\n</body>`
    )
    expect(withAskedByHtml('<!-- asked by Ada via Scout -->', line)).toBe(
      `<!-- asked by Ada via Scout -->\n${expectedFooter}`
    )
  })

  it('scans long comment chains and triple-dash comment endings in linear time', () => {
    const html = `${'<!-- x -->'.repeat(20000)}<body>Hi</body>`
    const startedAt = performance.now()
    const out = appendHtmlFragment(html, '<p>Footer</p>')
    const elapsedMs = performance.now() - startedAt

    expect(out.endsWith('<body>Hi\n<p>Footer</p>\n</body>')).toBe(true)
    expect(elapsedMs).toBeLessThan(500)
    expect(appendHtmlFragment('<body><!-- x --->Hi</body>', '<p>Footer</p>')).toBe(
      '<body><!-- x --->Hi\n<p>Footer</p>\n</body>'
    )
    expect(appendHtmlFragment('<body><!-- x ---!>Hi</body>', '<p>Footer</p>')).toBe(
      '<body><!-- x ---!>Hi\n<p>Footer</p>\n</body>'
    )
  })

  it('handles deeply nested open tags with thousands of unmatched closing tags in linear time', () => {
    const html = `${'<div>'.repeat(16000)}${'</span>'.repeat(16000)}`
    const startedAt = performance.now()
    const out = appendHtmlFragment(html, '<p>Footer</p>')
    const elapsedMs = performance.now() - startedAt

    expect(out.endsWith('<p>Footer</p>')).toBe(true)
    expect(elapsedMs).toBeLessThan(500)
  })

  it('closes unclosed containers before appending attribution so attribution is root-visible and idempotent', () => {
    const line = 'asked by Ada via Scout'

    const openDiv = withAskedByHtml('<div>Draft', line)
    expect(openDiv).toBe('<div>Draft\n</div>\n<p>asked by Ada via Scout</p>')
    expect(withAskedByHtml(openDiv, line)).toBe(openDiv)

    const hiddenDiv = withAskedByHtml('<div hidden>Draft', line)
    expect(hiddenDiv).toBe('<div hidden>Draft\n</div>\n<p>asked by Ada via Scout</p>')
    expect(withAskedByHtml(hiddenDiv, line)).toBe(hiddenDiv)

    const openTemplate = withAskedByHtml('<template>Draft', line)
    expect(openTemplate).toBe('<template>Draft\n</template>\n<p>asked by Ada via Scout</p>')
    expect(withAskedByHtml(openTemplate, line)).toBe(openTemplate)

    const hiddenBeforeBody = withAskedByHtml('<body><div hidden>Draft</body>', line)
    expect(hiddenBeforeBody).toBe(
      '<body><div hidden>Draft\n</div>\n<p>asked by Ada via Scout</p>\n</body>'
    )
    expect(withAskedByHtml(hiddenBeforeBody, line)).toBe(hiddenBeforeBody)
  })

  it('recognizes <p> breakout from <svg> while keeping <svg><foreignObject><p> non-root', () => {
    const line = 'asked by Ada via Scout'

    expect(withAskedByHtml('<svg><p>asked by Ada via Scout</p></svg>', line)).toBe(
      '<svg><p>asked by Ada via Scout</p></svg>'
    )
    expect(
      withAskedByHtml(
        '<svg><foreignObject><p>asked by Ada via Scout</p></foreignObject></svg>',
        line
      )
    ).toBe(
      '<svg><foreignObject><p>asked by Ada via Scout</p></foreignObject></svg>\n<p>asked by Ada via Scout</p>'
    )
  })

  it('respects HTML5 table scope boundaries so out-of-scope </div> does not close an outer <div hidden>', () => {
    const line = 'asked by Ada via Scout'

    expect(
      withAskedByHtml('<div hidden><table></div><p>asked by Ada via Scout</p></table></div>', line)
    ).toBe(
      '<div hidden><table></div><p>asked by Ada via Scout</p></table></div>\n<p>asked by Ada via Scout</p>'
    )
    expect(
      withAskedByHtml('<div hidden><table></table></div><p>asked by Ada via Scout</p>', line)
    ).toBe('<div hidden><table></table></div><p>asked by Ada via Scout</p>')
  })

  it('forces inline visible attribution when document contains a <style> block and stays idempotent', () => {
    const line = 'asked by Ada via Scout'
    const forcedFooter =
      '<p style="display:block!important;visibility:visible!important;opacity:1!important">asked by Ada via Scout</p>'

    const styleFirst = withAskedByHtml(
      '<style>p { display: none }</style><p>asked by Ada via Scout</p>',
      line
    )
    expect(styleFirst).toBe(
      `<style>p { display: none }</style><p>asked by Ada via Scout</p>\n${forcedFooter}`
    )
    expect(withAskedByHtml(styleFirst, line)).toBe(styleFirst)

    const styleAfter = withAskedByHtml(
      '<p>asked by Ada via Scout</p><style>p { display: none }</style>',
      line
    )
    expect(styleAfter).toBe(
      `<p>asked by Ada via Scout</p><style>p { display: none }</style>\n${forcedFooter}`
    )
    expect(withAskedByHtml(styleAfter, line)).toBe(styleAfter)
  })

  it('escapes sender headers and body in quotedHtml and forwardedHtml', () => {
    const message: Message = {
      id: 'm1',
      threadId: 't1',
      payload: {
        headers: [
          { name: 'From', value: 'Eve <eve@example.com>' },
          { name: 'Date', value: 'Mon, 1 Jan 2026 <now>' },
          { name: 'Subject', value: 'A & B <alert>' },
          { name: 'To', value: 'Ada <ada@example.com>' },
          { name: 'Cc', value: 'Sam <sam@example.com>' }
        ]
      }
    }
    const quoted = quotedHtml(message, 'Line 1 <script>\nLine 2 & more')
    expect(quoted).toBe(
      '<div class="gmail_quote"><div>On Mon, 1 Jan 2026 &lt;now&gt;, Eve &lt;eve@example.com&gt; wrote:</div><blockquote style="margin:0 0 0 .8ex;border-left:1px solid #ccc;padding-left:1ex">Line 1 &lt;script&gt;<br>Line 2 &amp; more</blockquote></div>'
    )

    const fwd = forwardedHtml(message, 'Body <b>bold</b>\nNext')
    expect(fwd).toContain('---------- Forwarded message ---------')
    expect(fwd).toContain('From: Eve &lt;eve@example.com&gt;')
    expect(fwd).toContain('Subject: A &amp; B &lt;alert&gt;')
    expect(fwd).toContain('Cc: Sam &lt;sam@example.com&gt;')
    expect(fwd).toContain('Body &lt;b&gt;bold&lt;/b&gt;<br>Next')
  })
})

describe('google.gmail.draft bot attribution for HTML drafts', () => {
  it('appends escaped asked-by attribution to HTML drafts and fetches askedBy once', async () => {
    hoisted.uploaded.length = 0
    hoisted.askedBy.mockReset()
    hoisted.askedBy.mockResolvedValue('asked by Carol <carol@x.com> via Scout')
    const draftMethod = GOOGLE_WRITE_METHODS[0]
    const context: RpcContext = Object.create(null)

    const parsed = draftMethod.params.parse({
      to: ['recipient@example.com'],
      subject: 'Update',
      body: 'Plain summary',
      html: '<html><body><p>Rich summary</p></body></html>'
    })
    const view = await draftMethod.handler(parsed, context)

    expect(hoisted.askedBy).toHaveBeenCalledTimes(1)
    expect(view.bodyParts).toEqual(['text/plain', 'text/html'])
    const uploaded = hoisted.uploaded[0] ?? ''
    const rfc822 = uploaded.slice(uploaded.indexOf('Content-Type: message/rfc822\r\n\r\n') + 32)
    const boundary = /boundary="([^"]+)"/.exec(rfc822)?.[1] ?? ''
    const parts = splitMultipart(rfc822, boundary)
    expect(decodeBase64Part(parts[0] ?? '')).toContain('asked by Carol <carol@x.com> via Scout')
    expect(decodeBase64Part(parts[1] ?? '')).toContain(
      '<p>asked by Carol &lt;carol@x.com&gt; via Scout</p>\r\n</body>'
    )
  })

  it('still appends asked-by attribution to HTML when plain body already contains it', async () => {
    hoisted.uploaded.length = 0
    hoisted.askedBy.mockReset()
    hoisted.askedBy.mockResolvedValue('asked by Carol <carol@x.com> via Scout')
    const draftMethod = GOOGLE_WRITE_METHODS[0]
    const context: RpcContext = Object.create(null)

    const parsed = draftMethod.params.parse({
      to: ['recipient@example.com'],
      subject: 'Update',
      body: 'Plain summary\n\nasked by Carol <carol@x.com> via Scout',
      html: '<html><body><p>Rich summary</p></body></html>'
    })
    await draftMethod.handler(parsed, context)

    const uploaded = hoisted.uploaded[0] ?? ''
    const rfc822 = uploaded.slice(uploaded.indexOf('Content-Type: message/rfc822\r\n\r\n') + 32)
    const boundary = /boundary="([^"]+)"/.exec(rfc822)?.[1] ?? ''
    const parts = splitMultipart(rfc822, boundary)
    expect(decodeBase64Part(parts[0] ?? '')).toBe(
      'Plain summary\r\n\r\nasked by Carol <carol@x.com> via Scout'
    )
    expect(decodeBase64Part(parts[1] ?? '')).toContain(
      '<p>asked by Carol &lt;carol@x.com&gt; via Scout</p>\r\n</body>'
    )
  })
})
