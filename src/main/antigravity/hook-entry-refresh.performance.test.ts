import { parseTree } from 'jsonc-parser'
import { beforeEach, expect, it, vi } from 'vitest'
import type * as JsonParser from 'jsonc-parser'

vi.mock('jsonc-parser', async (original) => {
  const parser = await original<typeof JsonParser>()
  return { ...parser, parseTree: vi.fn(parser.parseTree) }
})

import { refreshAntigravityHookEntries } from './hook-entry-refresh'

beforeEach(() => vi.clearAllMocks())

it.each([100, 1000])('parses once when refreshing %i stale entries', (count) => {
  const raw = JSON.stringify({
    'orca-status': {
      PreToolUse: Array.from({ length: count }, () => ({
        hooks: [{ type: 'command', command: '/old/.orca/agent-hooks/antigravity-hook.sh' }]
      }))
    },
    userData: 'x'.repeat(count * 1024)
  })
  const refreshed = refreshAntigravityHookEntries(raw, () => 'current-command')

  expect(parseTree).toHaveBeenCalledTimes(1)
  expect(refreshed).not.toContain('/old/')
  expect(JSON.parse(refreshed)['orca-status'].PreToolUse).toHaveLength(count)
})
