import { expect, it } from 'vitest'
import { matchesMcpServer } from './McpServerSearch'

it('searches the HTTP origin and path without matching credentials, query or fragment', () => {
  const url = 'https://alice:password@bücher.example.test/Tools/工具?token=secret#private'
  expect(matchesMcpServer('工具', 'docs', url)).toBe(true)
  expect(matchesMcpServer('BÜCHER.example', 'docs', url)).toBe(true)
  expect(matchesMcpServer('xn--bcher-kva.example', 'docs', url)).toBe(true)
  expect(matchesMcpServer('EXAMPLE.TEST/too', 'docs', url)).toBe(true)
  for (const term of ['alice', 'password', 'secret', 'private']) {
    expect(matchesMcpServer(term, 'docs', url)).toBe(false)
  }
})
