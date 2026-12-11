import { afterEach, describe, expect, it, vi } from 'vitest'
import { normalizeCommandPositionals, parseArgs } from '../../arguments/args'
import { specPaths } from '../../discovery/command-spec'
import { dispatch } from '../../dispatch/dispatch'
import { COMMAND_SPECS } from '../../specs/index'
import { RuntimeClient } from '../../runtime/client'

describe('orchestration ask --to CLI handling', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it.each([[['--to', '']], [['--to=']]])(
    'rejects an empty --to (%j) before any runtime call',
    async (toArgs) => {
      const argv = ['orchestration', 'ask', '--question', 'Which base branch?', ...toArgs]
      const paths = COMMAND_SPECS.flatMap((spec) => specPaths(spec))
      const parsed = normalizeCommandPositionals(
        COMMAND_SPECS,
        parseArgs(argv, paths, COMMAND_SPECS)
      )
      const client = new RuntimeClient('/tmp/orca-unused', 1_000, null, null)
      const call = vi.spyOn(client, 'call')

      await expect(
        dispatch(['orchestration', 'ask'], { flags: parsed.flags, client, cwd: '/tmp', json: true })
      ).rejects.toMatchObject({
        code: 'invalid_argument',
        message: 'Missing value for --to'
      })
      expect(call).not.toHaveBeenCalled()
    }
  )
})
