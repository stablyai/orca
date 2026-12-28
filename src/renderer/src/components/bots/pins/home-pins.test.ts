import { expect, it } from 'vitest'
import { decodePins } from './home-pins'

it('restores existing message pins and distinct file locations without accepting malformed paths', () => {
  const message = { sessionId: 'chat', messageId: 'reply', title: 'Release checklist' }
  const file = { path: '/docs/计划.md' }
  const position = { ...file, line: 12, column: 4 }
  const windows = { path: 'C:\\docs\\Plan.md', line: 20 }
  const stored = JSON.stringify([
    message,
    file,
    position,
    position,
    windows,
    { path: '../Plan.md' },
    { path: 'https://example.com/Plan.md' },
    { ...file, line: -1 },
    { ...file, column: 2 }
  ])
  expect(decodePins(stored)).toEqual([message, file, position, windows])
})
