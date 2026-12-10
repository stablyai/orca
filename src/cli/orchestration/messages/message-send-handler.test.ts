import { afterEach, describe, expect, it, vi } from 'vitest'
import { normalizeCommandPositionals, parseArgs } from '../../arguments/args'
import { specPaths } from '../../discovery/command-spec'
import { dispatch } from '../../dispatch/dispatch'
import { COMMAND_SPECS } from '../../specs/index'
import { RuntimeClient } from '../../runtime/client'

describe('orchestration send --type CLI handling', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('rejects an empty --type instead of sending an untyped status message', async () => {
    const argv = ['orchestration', 'send', '--subject', 'hi', '--to', 'bot:Other', '--type', '']
    const paths = COMMAND_SPECS.flatMap((spec) => specPaths(spec))
    const parsed = normalizeCommandPositionals(COMMAND_SPECS, parseArgs(argv, paths, COMMAND_SPECS))
    const client = new RuntimeClient('/tmp/orca-unused', 1_000, null, null)
    const call = vi.spyOn(client, 'call')

    await expect(
      dispatch(['orchestration', 'send'], { flags: parsed.flags, client, cwd: '/tmp', json: true })
    ).rejects.toMatchObject({
      code: 'invalid_argument',
      message: 'Missing value for --type'
    })
    expect(call).not.toHaveBeenCalled()
  })
})
