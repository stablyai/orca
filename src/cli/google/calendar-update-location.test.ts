import { describe, expect, it, vi } from 'vitest'
import { normalizeCommandPositionals, parseArgs } from '../arguments/args'
import type { HandlerContext } from '../dispatch/dispatch'
import { GOOGLE_WRITE_COMMAND_SPECS } from '../specs/google-write'
import { CalendarUpdateParams } from '../../shared/rpc-contract/google-write-params'
import { GOOGLE_WRITE_HANDLERS } from './google-write'

async function sentUpdateWhere(extraArgs: string[]): Promise<string | undefined> {
  const paths = GOOGLE_WRITE_COMMAND_SPECS.map((spec) => spec.path)
  const parsed = parseArgs(
    ['calendar', 'update', 'e1', ...extraArgs],
    paths,
    GOOGLE_WRITE_COMMAND_SPECS
  )
  const { flags } = normalizeCommandPositionals(GOOGLE_WRITE_COMMAND_SPECS, parsed)
  const sent: unknown[] = []
  const call = vi.fn(async (_method: string, params: unknown) => {
    sent.push(JSON.parse(JSON.stringify(params)))
    return { result: { calendar: 'primary', event: { id: 'e1', title: 'T' } } }
  })
  vi.spyOn(console, 'log').mockImplementation(() => {})
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only these fields.
  const ctx = {
    flags,
    client: { call },
    json: true,
    cwd: process.cwd()
  } as unknown as HandlerContext
  await GOOGLE_WRITE_HANDLERS['calendar update']!(ctx)
  return CalendarUpdateParams.parse(sent[0]).where
}

describe('calendar update --where', () => {
  it('sends an empty --where so the host clears the location, and omits it otherwise', async () => {
    expect(await sentUpdateWhere(['--title', 'T'])).toBeUndefined()
    expect(await sentUpdateWhere(['--where', ''])).toBe('')
  })
})
