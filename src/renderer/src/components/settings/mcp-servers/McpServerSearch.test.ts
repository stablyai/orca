import { expect, it } from 'vitest'
import { matchesMcpServer } from './McpServerSearch'

it('searches the HTTP origin and path without matching credentials, query or fragment', () => {
  const url = 'https://alice:password@docs.example.test/Tools?token=secret#private'
  expect(matchesMcpServer('EXAMPLE.TEST/too', 'docs', url)).toBe(true)
  for (const term of ['alice', 'password', 'secret', 'private']) {
    expect(matchesMcpServer(term, 'docs', url)).toBe(false)
  }
})
