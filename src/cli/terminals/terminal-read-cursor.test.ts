import { expect, it, vi } from 'vitest'
import { parseArgs } from '../arguments/args'
import { RuntimeClient } from '../runtime/client'
import { TERMINAL_HANDLERS } from './terminal'

it.each([
  ['', 'Missing value for --cursor'],
  ['9007199254740993', '--cursor must be a non-negative safe integer']
])('rejects an invalid terminal stream cursor %j before reading', async (value, message) => {
  const client = new RuntimeClient('/mock/orca')
  const rpc = vi
    .spyOn(client, 'call')
    .mockRejectedValue(new Error('terminal.read must not be called'))
  const { flags } = parseArgs(['terminal', 'read', '--terminal=term_fixture', `--cursor=${value}`])
  await expect(
    TERMINAL_HANDLERS['terminal read']({ flags, client, cwd: '.', json: true })
  ).rejects.toMatchObject({ code: 'invalid_argument', message })
  expect(rpc).not.toHaveBeenCalled()
})
