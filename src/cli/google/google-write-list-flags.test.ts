import { expect, it, vi } from 'vitest'
import { normalizeCommandPositionals, parseArgs } from '../arguments/args'
import { RuntimeClient } from '../runtime/client'
import { GOOGLE_WRITE_COMMAND_SPECS } from '../specs/google-write'
import { GOOGLE_WRITE_HANDLERS } from './google-write'

function run(command: 'draft' | 'label', args: string[]) {
  const parsed = parseArgs(
    ['gmail', command, ...args],
    GOOGLE_WRITE_COMMAND_SPECS.map((spec) => spec.path),
    GOOGLE_WRITE_COMMAND_SPECS
  )
  const { flags } = normalizeCommandPositionals(GOOGLE_WRITE_COMMAND_SPECS, parsed)
  const client = new RuntimeClient('/mock/orca', undefined, null, null)
  const call = vi.spyOn(client, 'call').mockResolvedValue({
    id: 'req-1',
    ok: true,
    _meta: { runtimeId: 'mock-host' },
    result: { draft: { ref: 'gmail:draft:r-1' } }
  })
  vi.spyOn(console, 'log').mockImplementation(() => {})
  const done = GOOGLE_WRITE_HANDLERS[`gmail ${command}`]!({
    flags,
    client,
    json: true,
    cwd: '/tmp'
  })
  return { done, call }
}

// An empty list would make the revision keep the saved Cc instead of the one the user passed.
it('rejects a revision --cc that names only an empty group', async () => {
  const { done, call } = run('draft', [
    '--draft',
    'gmail:draft:r-1',
    '--cc',
    'Undisclosed recipients:;'
  ])
  await expect(done).rejects.toThrow(`--cc "Undisclosed recipients:;" doesn't list anything.`)
  expect(call).not.toHaveBeenCalled()
})

it('sends the mailboxes of a group passed as --cc', async () => {
  const { done, call } = run('draft', [
    '--draft',
    'gmail:draft:r-1',
    '--cc',
    'Team: a@x.com, "Lee, Kim" <lk@x.com>;'
  ])
  await done
  expect(call).toHaveBeenCalledWith(
    'google.gmail.draft',
    expect.objectContaining({ cc: ['a@x.com', '"Lee, Kim" <lk@x.com>'] })
  )
})

it('keeps a colon in a label name', async () => {
  const { done, call } = run('label', [
    'gmail:thread:t-1',
    '--add',
    'Work: Urgent',
    '--remove',
    'Status: Done'
  ])
  await done
  expect(call).toHaveBeenCalledWith(
    'google.gmail.modify',
    expect.objectContaining({ add: ['Work: Urgent'], remove: ['Status: Done'] })
  )
})

it.each([
  { name: 'add', args: ['--add', ''] },
  { name: 'remove', args: ['--remove', ''] },
  { name: 'add', args: ['--add', '', '--remove', 'inbox'] },
  { name: 'add', args: ['--add', 'Work', '--add', ''] }
])('rejects an empty --$name in $args before calling Google', async ({ name, args }) => {
  const { done, call } = run('label', ['gmail:thread:t-1', ...args])
  await expect(done).rejects.toMatchObject({
    code: 'invalid_argument',
    message: `--${name} "" doesn't list anything.`
  })
  expect(call).not.toHaveBeenCalled()
})

it.each([
  { name: 'to', args: ['--to', ''] },
  { name: 'cc', args: ['--cc', 'a@x.com', '--cc', ''] }
])('rejects an empty draft --$name in $args before calling Google', async ({ name, args }) => {
  const { done, call } = run('draft', ['--draft', 'gmail:draft:r-1', ...args])
  await expect(done).rejects.toMatchObject({
    code: 'invalid_argument',
    message: `--${name} "" doesn't list anything.`
  })
  expect(call).not.toHaveBeenCalled()
})

it.each(['draft', 'reply-to', 'forward'])(
  'rejects an empty --%s before calling Google',
  async (name) => {
    const { done, call } = run('draft', [`--${name}`, '', '--body', 'Shorter version'])
    await expect(done).rejects.toMatchObject({
      code: 'invalid_argument',
      message: `Missing value for --${name}`
    })
    expect(call).not.toHaveBeenCalled()
  }
)
