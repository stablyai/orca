import { describe, expect, it } from 'vitest'
import { attachmentsOf, bodyParts, partText, type Part } from './google-gmail-message'

const text = (mimeType: string, partId: string, contentId?: string): Part => ({
  mimeType,
  partId,
  body: { data: 'eA' },
  ...(contentId ? { headers: [{ name: 'Content-ID', value: contentId }] } : {})
})
const plain = (partId: string, contentId?: string) => text('text/plain', partId, contentId)
const html = (partId: string, contentId?: string) => text('text/html', partId, contentId)
const emptyPlain: Part = { ...plain('empty'), body: { size: 0, data: '' } }
const blankPlain: Part = { ...plain('blank'), body: { data: 'DQo' } }
const emptyHtml: Part = { ...html('empty-html', '<empty@x>'), body: { size: 0 } }
const storedPlain: Part = { ...plain('stored'), body: { attachmentId: 'a' } }
const image: Part = { mimeType: 'image/png', partId: 'image' }
const file: Part = { ...html('file'), filename: 'report.html' }
const unnamedFile = (part: Part): Part => ({
  ...part,
  headers: [{ name: 'Content-Disposition', value: 'attachment' }]
})
const group = (subtype: string, ...parts: Part[]): Part => ({
  mimeType: `multipart/${subtype}`,
  parts
})
const related = (contentType: string, ...parts: Part[]): Part => ({
  ...group('related', ...parts),
  headers: [{ name: 'Content-Type', value: contentType }]
})
const version = group('alternative', plain('first'), html('first-html'))

describe('bodyParts', () => {
  it('reads mixed-case MIME parts and converts the selected HTML body to text', async () => {
    const report = { ...html('report'), mimeType: 'Text/HTML' }
    const resource = { ...plain('resource'), mimeType: 'TEXT/PLAIN' }
    const parts = bodyParts({ mimeType: 'Multipart/Related', parts: [report, resource] })
    expect(parts).toEqual([report])
    expect(bodyParts(resource)).toEqual([resource])
    expect(await partText(report, Buffer.from('<b>Ready</b>').toString('base64url'))).toBe('Ready')
  })

  it.each<[string, Part, string[]]>([
    [
      'keeps a separate HTML-only alternative after a plain cover note',
      group('mixed', plain('note'), group('alternative', emptyPlain, html('report'))),
      ['note', 'report']
    ],
    [
      'keeps an HTML-only section after an alternative',
      group('mixed', version, file, html('second')),
      ['first', 'second']
    ],
    [
      'keeps an HTML-only section before an alternative',
      group('mixed', group('related', html('zero'), image), version),
      ['zero', 'first']
    ],
    [
      'keeps a section inside a signed message',
      group('signed', group('mixed', version, html('second')), {
        mimeType: 'application/pgp-signature'
      }),
      ['first', 'second']
    ],
    [
      'shows bare plain and HTML siblings once',
      group('mixed', plain('first'), html('first-html')),
      ['first']
    ],
    [
      'shows plain beside related HTML once',
      group('mixed', plain('first'), group('related', html('first-html'), image)),
      ['first']
    ],
    [
      'does not count a plain attachment as a version',
      group('mixed', html('only'), { ...plain('log'), filename: 'log.txt' }),
      ['only']
    ],
    [
      'shows the HTML version when the plain one is empty',
      group('alternative', emptyPlain, html('only')),
      ['only']
    ],
    [
      'shows HTML when the decoded plain version is only a line break',
      group('alternative', blankPlain, html('body')),
      ['body']
    ],
    [
      'keeps the whitespace of a plain draft instead of substituting a related resource',
      related('multipart/related', blankPlain, html('resource')),
      ['blank']
    ],
    [
      'keeps an HTML-only section beside an empty plain part',
      group('mixed', emptyPlain, version, html('second')),
      ['first', 'second']
    ],
    [
      'prefers plain text that Gmail stores separately',
      group('alternative', storedPlain, html('stored-html')),
      ['stored']
    ],
    [
      'prefers plain over HTML split around an attachment',
      group('alternative', plain('first'), group('mixed', html('a'), file, html('b'))),
      ['first']
    ],
    [
      'reads the first related part, not its text resources',
      group('related', html('root'), plain('resource')),
      ['root']
    ],
    [
      'reads the related part that start names',
      related(
        'multipart/related; boundary=b; start-info="x"; start="<root@x>"',
        plain('resource', '<resource@x>'),
        html('root', '<root@x>')
      ),
      ['root']
    ],
    [
      'reads the first related text when the root has none',
      related('multipart/related; start=<missing>', image, html('body')),
      ['body']
    ],
    [
      'ignores start inside another quoted parameter',
      related(
        'multipart/related; start-info="text/html;start=<resource@x>;v=1"; start="<root@x>"',
        plain('root', '<root@x>'),
        html('resource', '<resource@x>')
      ),
      ['root']
    ],
    [
      'skips an empty HTML part when no part is the named root',
      related('multipart/related; start=<missing>', image, emptyHtml, html('body')),
      ['body']
    ],
    [
      'keeps a named root that is empty',
      related('multipart/related; start="<empty@x>"', html('resource'), emptyHtml),
      ['empty-html']
    ],
    [
      'leaves out an unnamed attachment',
      group('mixed', version, unnamedFile(html('report'))),
      ['first']
    ],
    [
      'does not let an unnamed plain attachment hide the HTML body',
      group('mixed', html('only'), unnamedFile(plain('log'))),
      ['only']
    ],
    [
      'shows an unnamed attachment that is the only text',
      group('mixed', image, unnamedFile(html('only'))),
      ['only']
    ]
  ])('%s', (_name, message, expected) => {
    expect(bodyParts(message).map((part) => part.partId)).toEqual(expected)
  })
})

describe('attachmentsOf', () => {
  // Saving a draft again keeps only its body text and the attachments listed here.
  it('lists an unnamed attachment only when the body leaves it out', () => {
    const names = (payload: Part) =>
      attachmentsOf({ id: 'm', threadId: 't', payload }).map((file) => file.name)
    const report = unnamedFile(html('report'))
    expect(names(group('mixed', version, file, report))).toEqual(['report.html', 'noname'])
    expect(names(group('mixed', image, report))).toEqual([])
  })
})
