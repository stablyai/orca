import { afterEach, expect, it, vi } from 'vitest'
import { normalizeCommandPositionals, parseArgs } from '../arguments/args'
import { RuntimeClient } from '../runtime/client'
import { GOOGLE_FILES_COMMAND_SPECS } from '../specs/google-files'
import { GOOGLE_FILES_HANDLERS } from './google-files'

afterEach(() => {
  vi.restoreAllMocks()
})

function run(command: string, args: string[]) {
  const parsed = parseArgs(
    [...command.split(' '), ...args],
    GOOGLE_FILES_COMMAND_SPECS.map((spec) => spec.path),
    GOOGLE_FILES_COMMAND_SPECS
  )
  const { flags } = normalizeCommandPositionals(GOOGLE_FILES_COMMAND_SPECS, parsed)
  const client = new RuntimeClient('/mock/orca', undefined, null, null)
  const call = vi.spyOn(client, 'call').mockRejectedValue(new Error('unexpected Google call'))
  const done = GOOGLE_FILES_HANDLERS[command]!({
    flags,
    client,
    json: true,
    cwd: '/tmp'
  })
  return { done, call }
}

it.each([
  { command: 'sheets read', flag: 'tab', args: ['s1', '--tab', ''] },
  { command: 'sheets append', flag: 'tab', args: ['s1', '--tab', '   ', '--values', '[["a"]]'] }
])('rejects a blank --$flag on $command before calling Google', async ({ command, flag, args }) => {
  const { done, call } = run(command, args)
  await expect(done).rejects.toMatchObject({
    code: 'invalid_argument',
    message: `Missing value for --${flag}`
  })
  expect(call).not.toHaveBeenCalled()
})
