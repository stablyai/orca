import { expect, it, vi } from 'vitest'
import { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import { getTerminalHandle } from './terminal-selector'

const ptyId = 'ssh:worker@@pane-2'
const target = { ptyId, handle: 'term_worker', connected: true }
const other = { ptyId: 'ssh:other@@pane-2', handle: 'term_other', connected: true }

function reply(terminals: (typeof target)[], omittedHostIds: string[] = [], truncated = false) {
  return {
    id: 'list',
    ok: true as const,
    result: { terminals, hostScope: { omittedHostIds }, truncated },
    _meta: { runtimeId: 'host' }
  }
}

function lookup() {
  const client = new RuntimeClient(process.cwd(), undefined, null, null)
  return {
    call: vi.spyOn(client, 'call'),
    resolve: (value = `pty:${ptyId}`) =>
      getTerminalHandle(new Map([['terminal', value]]), '.', client)
  }
}

it('selects the connected exact PTY even when a legacy host ignores the filter', async () => {
  const { call, resolve } = lookup()
  call.mockResolvedValue(reply([other, { ...target, connected: false, handle: 'gone' }, target]))
  await expect(resolve()).resolves.toBe('term_worker')
})

it('refuses to target an ambiguous PTY or a truncated legacy inventory without the PTY', async () => {
  const { call, resolve } = lookup()
  call
    .mockResolvedValueOnce(reply([target, { ...target, handle: 'term_duplicate' }]))
    .mockResolvedValueOnce(reply([other], [], true))
  await expect(resolve()).rejects.toMatchObject({ code: 'invalid_argument' })
  await expect(resolve()).rejects.toThrow(/truncated/i)
})

it('uses cached identity when the target host was omitted, and respects fresh evidence of exit', async () => {
  const { call, resolve } = lookup()
  call
    .mockResolvedValueOnce(reply([other], ['ssh:worker']))
    .mockResolvedValueOnce(reply([target]))
    .mockResolvedValueOnce(reply([other], ['ssh:elsewhere']))
    .mockResolvedValueOnce(reply([target]))
  await expect(resolve()).resolves.toBe('term_worker')
  await expect(resolve()).rejects.toMatchObject({ code: 'terminal_not_found' })
})

it('recovers cached identity when live inventory is unavailable and preserves other failures', async () => {
  const { call, resolve } = lookup()
  call
    .mockRejectedValueOnce(
      new RuntimeClientError('internal_error', 'terminal_liveness_unavailable')
    )
    .mockResolvedValueOnce(reply([target]))
    .mockRejectedValueOnce(new RuntimeClientError('runtime_unavailable', 'unavailable'))
  await expect(resolve()).resolves.toBe('term_worker')
  await expect(resolve()).rejects.toMatchObject({ code: 'runtime_unavailable' })
})

it.each(['pty:   ', `pty:${'a'.repeat(513)}`])('rejects an invalid PTY selector', async (value) => {
  await expect(lookup().resolve(value)).rejects.toMatchObject({ code: 'invalid_argument' })
})

it('refuses a truncated legacy page even if exactly one connected handle on the page matches', async () => {
  const { call, resolve } = lookup()
  call.mockResolvedValue(reply([other, target], [], true))
  await expect(resolve()).rejects.toThrow(/truncated/i)
})
