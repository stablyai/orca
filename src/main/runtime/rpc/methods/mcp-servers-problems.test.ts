import { describe, expect, it, vi } from 'vitest'

const calls = vi.hoisted(() => {
  const state: { keys: string[]; homes: unknown[] } = { keys: [], homes: [] }
  return state
})

vi.mock('../../../mcp-servers/mcp-host-list-health-checks', () => ({
  joinHostListHealthCheck: async (
    key: string,
    _client: string,
    _signal: unknown,
    run: (signal: AbortSignal) => Promise<unknown>
  ) => {
    calls.keys.push(key)
    return await run(new AbortController().signal)
  }
}))
vi.mock('../../../mcp-servers/mcp-host-list-folder', () => ({ mcpHostListFolder: () => '/host' }))
vi.mock('../../../mcp-servers/mcp-host-list-launch', () => ({
  mcpServerProblemTargets: async () => ({
    ids: new Map([['linear', 'id-linear']]),
    names: new Set(['linear'])
  })
}))
vi.mock('../../../bots/bot-tools-revision', () => ({ botToolsEpoch: () => 1 }))
vi.mock('../../../bots/bot-tools-host', () => ({
  botToolProblems: async () => ({ linear: { kind: 'failed' } })
}))
vi.mock('./bots-tools', () => ({
  toolsHomeFor: async (_runtime: unknown, _agent: string, chatArgs: unknown) => {
    calls.homes.push(chatArgs)
    return {}
  }
}))

const { hostListProblems } = await import('./mcp-servers-problems')

function context(codexArgs: string) {
  const settings = { agentDefaultArgs: { codex: codexArgs } }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields hostListProblems reads
  return {
    runtime: { requireStore: () => ({ getSettings: () => settings }) },
    connectionId: 'w1'
  } as never
}

describe('hostListProblems', () => {
  it('runs each request under the Arguments it was admitted with, and names them', async () => {
    const a = await hostListProblems({ agent: 'codex' }, context('-c a=1'))
    const b = await hostListProblems({ agent: 'codex' }, context('-c b=2'))
    // Other settings are another check, never joined.
    expect(calls.keys[0]).not.toBe(calls.keys[1])
    expect(calls.homes).toEqual([{ args: ['-c', 'a=1'] }, { args: ['-c', 'b=2'] }])
    expect(a.checkBasis).not.toBe(b.checkBasis)
    expect(a.problems).toEqual({ 'id-linear': { kind: 'failed' } })
  })

  it('names no Arguments for Claude Code', async () => {
    expect(
      (await hostListProblems({ agent: 'claude' }, context('-c a=1'))).checkBasis
    ).toBeUndefined()
  })
})
