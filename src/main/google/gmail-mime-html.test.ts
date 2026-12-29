import { expect, it } from 'vitest'
import { buildMimeMessage } from './gmail-mime-message'

const draft = { to: [], cc: [], bcc: [], subject: 'Hi', body: 'Hello', attachments: [] }

it('uses plain text for an HTML draft without attachments', () => {
  const mime = buildMimeMessage({ ...draft, html: '<p>Hello <b>world</b></p>' }, 'b')
  expect(mime).toContain('Content-Type: multipart/alternative; boundary="b-alt"')
  expect(mime).toContain('Content-Type: text/plain; charset="UTF-8"')
  expect(mime).toContain('Content-Type: text/html; charset="UTF-8"')
})

it('nests alternative content inside mixed content when attachments exist', () => {
  const mime = buildMimeMessage(
    { ...draft, html: '<p>Hello</p>', attachments: [{ name: 'a.txt', data: Buffer.from('x') }] },
    'b'
  )
  expect(mime).toContain('Content-Type: multipart/mixed; boundary="b"')
  expect(mime).toContain('Content-Type: multipart/alternative; boundary="b-alt"')
  expect(mime).toContain('Content-Disposition: attachment; filename="a.txt"')
})
