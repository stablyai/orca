import { expect, it } from 'vitest'
import { bodyText } from './google-gmail-message'

it('decodes each MIME text part with its declared charset before extracting its text', () => {
  expect(
    bodyText({
      mimeType: 'multipart/mixed',
      parts: [
        {
          mimeType: 'text/plain',
          headers: [{ name: 'Content-Type', value: 'text/plain; charset="ISO-8859-1"' }],
          body: { data: 'Y2Fm6Q' }
        },
        { mimeType: 'text/plain', body: { data: '5pel5pys6Kqe' } }
      ]
    })
  ).toBe('café\n日本語')
  expect(
    bodyText({
      mimeType: 'text/html',
      headers: [{ name: 'content-type', value: 'text/html; charset=windows-1252' }],
      body: { data: 'PHA-Y2_7dDogNSCAPC9wPg' }
    })
  ).toBe('coût: 5 €')
  expect(
    bodyText({
      mimeType: 'text/plain',
      headers: [{ name: 'Content-Type', value: 'text/plain; charset=unknown-charset' }],
      body: { data: 'Y2Fmw6k' }
    })
  ).toBe('café')
  expect(
    bodyText({
      mimeType: 'text/plain',
      headers: [
        {
          name: 'Content-Type',
          value: 'text/plain; x-note="a; charset=windows-1252 "; charset=utf-8'
        }
      ],
      body: { data: 'Y2Fmw6k' }
    })
  ).toBe('café')
  expect(
    bodyText({
      mimeType: 'text/plain',
      headers: [{ name: 'Content-Type', value: 'text/plain; charset="iso\\-8859-1"' }],
      body: { data: 'Y2Fm6Q' }
    })
  ).toBe('café')
})
