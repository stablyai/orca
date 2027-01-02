import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TerminalQuickCommand } from '#shared/terminal/quick-commands/terminal-quick-command-types'
import { applyTerminalQuickCommandMutation } from '#shared/terminal/quick-commands/terminal-quick-commands'
import type { HandlerContext } from '../dispatch/dispatch'
import { QUICK_COMMAND_HANDLERS } from './quick-command'

function createMockContext(
  initial: TerminalQuickCommand[],
  flags: Record<string, string | boolean> = {}
): { ctx: HandlerContext; getCommands: () => TerminalQuickCommand[] } {
  let commands = [...initial]
  const client = {
    call: vi.fn(async (method: string, params?: { mutation?: unknown; repo?: string }) => {
      if (method === 'repo.show') {
        const selector = params?.repo ?? ''
        return { ok: true, id: 1, result: { repo: { id: selector } } }
      }
      if (method === 'settings.getTerminalQuickCommands') {
        return { ok: true, id: 1, result: { terminalQuickCommands: commands } }
      }
      if (method === 'settings.updateTerminalQuickCommands') {
        const mutation = params?.mutation as Parameters<typeof applyTerminalQuickCommandMutation>[1]
        commands = applyTerminalQuickCommandMutation(commands, mutation)
        return { ok: true, id: 1, result: { terminalQuickCommands: commands } }
      }
      throw new Error(`Unexpected RPC call: ${method}`)
    })
  }
  const ctx = {
    cwd: process.cwd(),
    flags: new Map(Object.entries(flags)),
    json: true,
    client
  } as unknown as HandlerContext
  return { ctx, getCommands: () => commands }
}

describe('quick-command CLI handlers', () => {
  const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})

  afterEach(() => {
    logSpy.mockClear()
  })

  const sample: TerminalQuickCommand[] = [
    {
      id: 'qc-1',
      label: 'Dev',
      action: 'terminal-command',
      command: 'pnpm dev',
      appendEnter: true,
      scope: { type: 'global' }
    },
    {
      id: 'qc-2',
      label: 'Build',
      action: 'terminal-command',
      command: 'pnpm build',
      appendEnter: false,
      scope: { type: 'repo', repoId: 'repo-a' }
    }
  ]

  it('lists all quick commands and filters by scope and repo', async () => {
    const all = createMockContext(sample)
    await QUICK_COMMAND_HANDLERS['quick-command list'](all.ctx)
    const allOutput = JSON.parse(String(logSpy.mock.calls.at(-1)?.[0]))
    expect(allOutput.result.quickCommands).toHaveLength(2)

    const globalOnly = createMockContext(sample, { scope: 'global' })
    await QUICK_COMMAND_HANDLERS['quick-command list'](globalOnly.ctx)
    const globalOutput = JSON.parse(String(logSpy.mock.calls.at(-1)?.[0]))
    expect(globalOutput.result.quickCommands.map((c: TerminalQuickCommand) => c.id)).toEqual([
      'qc-1'
    ])

    const repoOnly = createMockContext(sample, { repo: 'repo-a' })
    await QUICK_COMMAND_HANDLERS['quick-command list'](repoOnly.ctx)
    const repoOutput = JSON.parse(String(logSpy.mock.calls.at(-1)?.[0]))
    expect(repoOutput.result.quickCommands.map((c: TerminalQuickCommand) => c.id)).toEqual([
      'qc-2'
    ])
  })

  it('shows a quick command by id and rejects unknown ids', async () => {
    const { ctx } = createMockContext(sample, { id: 'qc-2' })
    await QUICK_COMMAND_HANDLERS['quick-command show'](ctx)
    const output = JSON.parse(String(logSpy.mock.calls.at(-1)?.[0]))
    expect(output.result.quickCommand.label).toBe('Build')

    const missing = createMockContext(sample, { id: 'qc-missing' })
    await expect(QUICK_COMMAND_HANDLERS['quick-command show'](missing.ctx)).rejects.toThrow(
      /not found/i
    )
  })

  it('adds a terminal quick command and persists it via RPC', async () => {
    const { ctx, getCommands } = createMockContext([], {
      label: 'Test',
      command: 'pnpm test',
      scope: 'repo',
      repo: 'repo-b',
      'no-append-enter': true
    })
    await QUICK_COMMAND_HANDLERS['quick-command add'](ctx)
    const stored = getCommands()
    expect(stored).toHaveLength(1)
    expect(stored[0]).toMatchObject({
      label: 'Test',
      action: 'terminal-command',
      command: 'pnpm test',
      appendEnter: false,
      scope: { type: 'repo', repoId: 'repo-b' }
    })
  })

  it('edits an existing quick command in place', async () => {
    const { ctx, getCommands } = createMockContext(sample, {
      id: 'qc-1',
      command: 'pnpm start',
      'no-append-enter': true
    })
    await QUICK_COMMAND_HANDLERS['quick-command edit'](ctx)
    const updated = getCommands().find((c) => c.id === 'qc-1')
    expect(updated).toMatchObject({
      id: 'qc-1',
      label: 'Dev',
      command: 'pnpm start',
      appendEnter: false
    })
  })

  it('removes a quick command by id', async () => {
    const { ctx, getCommands } = createMockContext(sample, { id: 'qc-1' })
    await QUICK_COMMAND_HANDLERS['quick-command rm'](ctx)
    expect(getCommands().map((c) => c.id)).toEqual(['qc-2'])
  })
})
