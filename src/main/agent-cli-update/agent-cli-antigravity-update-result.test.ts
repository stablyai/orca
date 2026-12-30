import { expect, it } from 'vitest'
import { manualUpdateResult } from './agent-cli-updater-output'

it('rejects an unchanged Antigravity version when its release manifest is unavailable', async () => {
  const result = await manualUpdateResult(
    'antigravity',
    {
      program: '/bin/agy',
      realPath: '/bin/agy',
      command: 'agy',
      env: {},
      version: { prefixArgs: [], env: {} }
    },
    '1.5.32',
    '1.5.32',
    null,
    {
      code: 0,
      signal: null,
      stdout: '',
      stderr: '',
      output: '',
      timedOut: false,
      stoppedBecause: null
    },
    'agy update',
    {}
  )

  expect(result.ok).toBe(false)
})
