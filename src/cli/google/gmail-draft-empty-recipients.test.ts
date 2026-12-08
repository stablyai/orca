import { afterEach, expect, it, vi } from 'vitest'
import { normalizeCommandPositionals, parseArgs } from '../arguments/args'
import { dispatch } from '../dispatch/dispatch'
import { RuntimeClient } from '../runtime/client'
import { GOOGLE_WRITE_COMMAND_SPECS } from '../specs/google-write'

afterEach(() => vi.restoreAllMocks())

it('rejects explicitly empty recipient groups instead of retaining a revised draft header', async () => {
  const client = new RuntimeClient('/unused-gmail-test', 1_000, null, null)
  vi.spyOn(client, 'call').mockResolvedValue({
    id: 'request',
    ok: true,
    result: {},
    _meta: { runtimeId: 'fixture-host' }
  })
  vi.spyOn(console, 'log').mockImplementation(() => {})

  for (const name of ['to', 'cc', 'bcc']) {
    const argv = ['gmail', 'draft', '--draft', 'gmail:draft:draft1', `--${name}`, 'Empty:;']
    const parsed = normalizeCommandPositionals(
      GOOGLE_WRITE_COMMAND_SPECS,
      parseArgs(
        argv,
        GOOGLE_WRITE_COMMAND_SPECS.map((spec) => spec.path),
        GOOGLE_WRITE_COMMAND_SPECS
      )
    )
    await expect(
      dispatch(parsed.commandPath, {
        flags: parsed.flags,
        client,
        cwd: process.cwd(),
        json: true
      })
    ).rejects.toMatchObject({ code: 'invalid_argument' })
  }
})
