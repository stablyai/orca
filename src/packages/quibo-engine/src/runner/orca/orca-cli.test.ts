import { describe, expect, it, vi } from 'vitest'
import { createOrcaCli, type Exec } from './orca-cli'

function okReply(result: unknown): { code: number; stdout: string; stderr: string } {
  return { code: 0, stdout: JSON.stringify({ ok: true, result }), stderr: '' }
}

describe('createOrcaCli list polling deduplication and caching', () => {
  it('coalesces concurrent terminal list polls into a single CLI invocation', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const exec = vi.fn<Exec>(async () => {
      await gate
      return okReply({
        terminals: [{ handle: 'h1', worktreeId: 'w1', connected: true }],
        truncated: false
      })
    })

    const cli = createOrcaCli('orca', exec, '/tmp/user-data', { listCacheTtlMs: 2_000 })
    const calls = Promise.all([cli.terminals(), cli.terminals(), cli.terminals(), cli.terminals()])
    release()
    const results = await calls

    expect(exec).toHaveBeenCalledTimes(1)
    expect(results).toHaveLength(4)
    expect(results[0].terminals[0]?.handle).toBe('h1')
  })

  it('serves cached terminal list within TTL and refreshes after TTL expires', async () => {
    let clock = 1_000
    let count = 0
    const exec = vi.fn<Exec>(async () => {
      count += 1
      return okReply({
        terminals: [{ handle: `h${count}`, worktreeId: 'w1', connected: true }],
        truncated: false
      })
    })

    const cli = createOrcaCli('orca', exec, '/tmp/user-data', {
      listCacheTtlMs: 2_000,
      now: () => clock
    })

    const first = await cli.terminals()
    clock += 500
    const second = await cli.terminals()
    clock += 2_000
    const third = await cli.terminals()

    expect(exec).toHaveBeenCalledTimes(2)
    expect(first.terminals[0]?.handle).toBe('h1')
    expect(second.terminals[0]?.handle).toBe('h1')
    expect(third.terminals[0]?.handle).toBe('h2')
  })

  it('invalidates the list cache when closeTerminal or launchAgent runs', async () => {
    let clock = 1_000
    let listCalls = 0
    const exec = vi.fn<Exec>(async (_program, args) => {
      if (args[0] === 'terminal' && args[1] === 'list') {
        listCalls += 1
        return okReply({
          terminals: [{ handle: `h${listCalls}`, worktreeId: 'w1', connected: true }],
          truncated: false
        })
      }
      return okReply({})
    })

    const cli = createOrcaCli('orca', exec, '/tmp/user-data', {
      listCacheTtlMs: 5_000,
      now: () => clock
    })

    await cli.terminals()
    await cli.closeTerminal('h1')
    clock += 100
    const afterClose = await cli.terminals()

    expect(listCalls).toBe(2)
    expect(afterClose.terminals[0]?.handle).toBe('h2')
  })

  it('does not cache rejected terminal list calls', async () => {
    let attempt = 0
    const exec = vi.fn<Exec>(async () => {
      attempt += 1
      if (attempt === 1) {
        return { code: 1, stdout: 'not-json', stderr: 'boom' }
      }
      return okReply({
        terminals: [{ handle: 'h1', worktreeId: 'w1', connected: true }],
        truncated: false
      })
    })

    const cli = createOrcaCli('orca', exec, '/tmp/user-data', { listCacheTtlMs: 2_000 })
    await expect(cli.terminals()).rejects.toThrow('gave no readable reply')
    const recovered = await cli.terminals()
    expect(exec).toHaveBeenCalledTimes(2)
    expect(recovered.terminals[0]?.handle).toBe('h1')
  })
})
