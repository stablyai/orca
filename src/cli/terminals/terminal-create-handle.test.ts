import { afterEach, describe, expect, it, vi } from 'vitest'
import { RuntimeClient } from '../runtime/client'
import { TERMINAL_HANDLERS } from './terminal'

function createWithResponse(terminal: unknown): Promise<void> {
  const client = new RuntimeClient('/tmp/orca-unused', 1_000, null, null)
  vi.spyOn(client, 'call').mockResolvedValue({
    ok: true,
    id: 'create',
    result: { terminal },
    _meta: { runtimeId: 'runtime' }
  })
  return TERMINAL_HANDLERS['terminal create']({
    flags: new Map([['worktree', 'id:workspace']]),
    client,
    cwd: '/tmp',
    json: true
  })
}

describe('terminal create response', () => {
  afterEach(() => vi.restoreAllMocks())

  it.each([null, {}, { handle: null }, { handle: 18 }, { handle: '' }, { handle: '  ' }])(
    'rejects an unusable handle before printing success',
    async (terminal) => {
      const output = vi.spyOn(console, 'log').mockImplementation(() => {})
      await expect(createWithResponse(terminal)).rejects.toMatchObject({ code: 'invalid_response' })
      expect(output).not.toHaveBeenCalled()
    }
  )

  it('prints the returned handle for follow-up commands', async () => {
    const output = vi.spyOn(console, 'log').mockImplementation(() => {})
    await createWithResponse({ handle: 'terminal-live', title: null })
    expect(JSON.parse(String(output.mock.calls[0]?.[0])).result.terminal.handle).toBe(
      'terminal-live'
    )
  })
})
