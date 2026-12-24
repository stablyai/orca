import { expect, it } from 'vitest'
import type { GoogleApi } from './google-api-client'
import { readDrive } from './google-drive-read'

it('reads and pages structured JSON/XML uploads while refusing binary suffixes', async () => {
  const id = 'drive-structured-text-fixture'
  const json = JSON.stringify({
    '@context': 'https://schema.org',
    description: '中文 😀'.repeat(4000)
  })
  const cases = [
    { type: 'application/ld+json', text: json },
    { type: 'application/vnd.api+json', text: '{"data":[{"id":"42"}]}' },
    { type: 'application/rss+xml', text: '<rss><channel><title>新闻 😀</title></channel></rss>' },
    { type: 'image/svg+xml', text: '<svg xmlns="http://www.w3.org/2000/svg"><text>图</text></svg>' }
  ]
  for (const { type, text } of cases) {
    const api: GoogleApi = {
      email: 'structured-text@example.test',
      find: async (_service, _url, read) => read({ id, name: 'upload', mimeType: type }),
      bytes: async (_service, url, { maxBytes } = {}) => {
        expect(new URL(url).searchParams.get('alt')).toBe('media')
        expect(maxBytes).toBe(10 * 1024 * 1024)
        return Buffer.from(`\ufeff${text}`, type.endsWith('+xml') ? 'utf16le' : 'utf8')
      },
      get: async () => {
        throw new Error('Unexpected export')
      },
      send: async () => {
        throw new Error('Unexpected write')
      }
    }
    let combined = ''
    let paginated = false
    let offset: number | undefined
    do {
      const page = await readDrive(api, { ref: id, ...(offset === undefined ? {} : { offset }) })
      expect(page.source).toBe(type)
      combined += page.text
      offset = page.nextOffset
      paginated ||= offset !== undefined
    } while (offset !== undefined)
    expect(combined).toBe(text)
    expect(paginated).toBe(type === 'application/ld+json')

    for (const binary of ['application/vnd.example+zip', 'application/vnd.example+xml+gzip']) {
      api.find = async (_service, _url, read) => read({ id, name: 'archive', mimeType: binary })
      await expect(readDrive(api, { ref: id })).rejects.toThrow('Save it with')
    }
  }
})
