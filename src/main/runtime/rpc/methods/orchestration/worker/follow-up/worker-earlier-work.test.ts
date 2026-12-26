import { expect, it } from 'vitest'
import { parseStartOptions } from './worker-earlier-work'

it('starts a fresh follow-up of a copy worker as that copy, and a plain worker as its agent', () => {
  const copy = JSON.stringify({ agent: 'claude', agentCopy: 'claude.quick' })
  expect(parseStartOptions(copy).agent).toBe('claude.quick')
  expect(parseStartOptions(JSON.stringify({ agent: 'claude' })).agent).toBe('claude')
})
