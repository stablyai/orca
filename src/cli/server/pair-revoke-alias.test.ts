// Orca Cloud: older sandbox images revoke a removed teammate with `orca pair --revoke <id> --json` and
// check `.ok == true and .result.revoked == true`; upstream's form is `orca pair revoke <id>`.
import { afterEach, expect, it, vi } from 'vitest'
import { COMMAND_SPECS } from '../specs'
import { normalizeCommandPositionals, parseArgs, validateCommandAndFlags } from '../arguments/args'
import type { RuntimeClient } from '../runtime/client'
import { PAIR_HANDLERS } from './pair'

afterEach(() => {
  vi.restoreAllMocks()
})

function fakeClient(status: 'revoked' | 'not_found') {
  const call = vi.fn(async () => ({ ok: true, result: { status } }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the pair handlers read only these members.
  return { client: { isRemote: false, call } as unknown as RuntimeClient, call }
}

async function run(argv: string[], status: 'revoked' | 'not_found') {
  const paths = COMMAND_SPECS.map((spec) => spec.path)
  const parsed = normalizeCommandPositionals(COMMAND_SPECS, parseArgs(argv, paths, COMMAND_SPECS))
  validateCommandAndFlags(COMMAND_SPECS, parsed)
  const { client, call } = fakeClient(status)
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  await PAIR_HANDLERS[parsed.commandPath.join(' ')]({
    flags: parsed.flags,
    client,
    cwd: '/',
    json: true
  })
  return { call, output: JSON.parse(String(log.mock.lastCall?.[0])) }
}

it('revokes through the older `pair --revoke <id>` form with revoked: true beside status', async () => {
  const { call, output } = await run(['pair', '--revoke', 'dev-1', '--json'], 'revoked')
  expect(call).toHaveBeenCalledWith('pairing.revokeDevice', { deviceId: 'dev-1' })
  expect(output).toMatchObject({ ok: true, result: { status: 'revoked', revoked: true } })
})

it('answers revoked: false for an unknown ID in the older form', async () => {
  const { output } = await run(['pair', '--revoke', 'nobody', '--json'], 'not_found')
  expect(output).toMatchObject({ ok: true, result: { revoked: false } })
})

it('revokes through upstream `pair revoke <id>` with the same call', async () => {
  const { call, output } = await run(['pair', 'revoke', 'dev-1', '--json'], 'revoked')
  expect(call).toHaveBeenCalledWith('pairing.revokeDevice', { deviceId: 'dev-1' })
  expect(output).toMatchObject({ ok: true, result: { status: 'revoked' } })
})
