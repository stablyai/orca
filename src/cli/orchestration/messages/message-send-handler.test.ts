import { afterEach, describe, expect, it, vi } from 'vitest'
import { normalizeCommandPositionals, parseArgs } from '../../arguments/args'
import { specPaths } from '../../discovery/command-spec'
import { dispatch } from '../../dispatch/dispatch'
import { COMMAND_SPECS } from '../../specs/index'
import { RuntimeClient } from '../../runtime/client'

function parseSend(args: string[]) {
  const paths = COMMAND_SPECS.flatMap((spec) => specPaths(spec))
  return normalizeCommandPositionals(
    COMMAND_SPECS,
    parseArgs(['orchestration', 'send', ...args], paths, COMMAND_SPECS)
  )
}

// An empty value from a shell variable must fail before the host reads it as an absent flag.
const EMPTY_FLAGS: [flag: string, args: string[]][] = [
  ['--type', ['--subject', 'hi', '--to', 'bot:Other', '--type', '']],
  ['--chat', ['--subject', 'hi', '--to', 'bot:Other', '--chat', '']],
  ['--item', ['--subject', 'hi', '--to', 'bot:Other', '--item', '']],
  ['--run', ['--subject', 'hi', '--to', 'bot:Other', '--run', '']],
  ['--thread-id', ['--subject', 'hi', '--to', 'bot:Other', '--thread-id', '']],
  // --on would otherwise check the peer runtime over RPC before the flag is validated.
  ['--to', ['--subject', 'hi', '--on', 'peer', '--to', '']],
  ['--on', ['--subject', 'hi', '--to', 'bot:Other', '--on', '']],
  ['--on-client', ['--subject', 'hi', '--to', 'bot:Other', '--on-client', '']]
]

describe('orchestration send empty flags', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it.each(EMPTY_FLAGS)('rejects an empty %s instead of sending it', async (flag, args) => {
    const parsed = parseSend(args)
    const client = new RuntimeClient('/tmp/orca-unused', 1_000, null, null)
    const call = vi.spyOn(client, 'call')

    await expect(
      dispatch(['orchestration', 'send'], { flags: parsed.flags, client, cwd: '/tmp', json: true })
    ).rejects.toMatchObject({
      code: 'invalid_argument',
      message: `Missing value for ${flag}`
    })
    expect(call).not.toHaveBeenCalled()
  })
})
