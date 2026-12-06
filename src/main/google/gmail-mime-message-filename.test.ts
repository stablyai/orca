import { expect, it } from 'vitest'
import { buildMimeMessage } from './gmail-mime-message'

it('encodes MIME-reserved punctuation in Unicode attachment filenames', () => {
  const message = buildMimeMessage({
    to: ['reader@example.com'],
    cc: [],
    bcc: [],
    subject: 'Attachments',
    body: 'Files attached.',
    attachments: [
      { name: 'résumé (1).pdf', data: Buffer.from('first') },
      { name: "été's*.txt", data: Buffer.from('second') },
      { name: 'report (1).pdf', data: Buffer.from('third') }
    ]
  })

  expect(message.match(/^Content-Disposition:.*$/gm)).toEqual([
    "Content-Disposition: attachment; filename*=UTF-8''r%C3%A9sum%C3%A9%20%281%29.pdf",
    "Content-Disposition: attachment; filename*=UTF-8''%C3%A9t%C3%A9%27s%2A.txt",
    'Content-Disposition: attachment; filename="report (1).pdf"'
  ])
})
