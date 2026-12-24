import { parseTree } from 'jsonc-parser'
import { beforeEach, expect, it, vi } from 'vitest'
import type * as JsonParser from 'jsonc-parser'

vi.mock('jsonc-parser', async (original) => {
  const parser = await original<typeof JsonParser>()
  return { ...parser, parseTree: vi.fn(parser.parseTree) }
})

import { refreshAntigravityHookEntries } from './hook-entry-refresh'

beforeEach(() => vi.clearAllMocks())

it.each([100, 1000])(
  'parses once and stays linear in document size when refreshing %i stale entries',
  (count) => {
    const raw = JSON.stringify({
      'orca-status': {
        PreToolUse: Array.from({ length: count }, () => ({
          hooks: [{ type: 'command', command: '/old/.orca/agent-hooks/antigravity-hook.sh' }]
        }))
      },
      userData: 'x'.repeat(count * 1024)
    })

    const originalSlice = String.prototype.slice
    const originalSubstring = String.prototype.substring
    let copiedChars = 0
    String.prototype.slice = function (...args: Parameters<string['slice']>) {
      const out = originalSlice.apply(this, args)
      copiedChars += out.length
      return out
    }
    String.prototype.substring = function (...args: Parameters<string['substring']>) {
      const out = originalSubstring.apply(this, args)
      copiedChars += out.length
      return out
    }

    let refreshed: string
    try {
      refreshed = refreshAntigravityHookEntries(raw, () => 'current-command')
    } finally {
      String.prototype.slice = originalSlice
      String.prototype.substring = originalSubstring
    }

    expect(parseTree).toHaveBeenCalledTimes(1)
    expect(copiedChars).toBeLessThanOrEqual(raw.length * 3)
    expect(refreshed).not.toContain('/old/')
    expect(JSON.parse(refreshed)['orca-status'].PreToolUse).toHaveLength(count)
  }
)
