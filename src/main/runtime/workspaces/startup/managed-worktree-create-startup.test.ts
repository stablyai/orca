import { describe, expect, it, vi } from 'vitest'
import { resolveManagedWorktreeCreateStartup } from './managed-worktree-create-startup'
import type { RuntimeManagedWorktreeCreateArgs } from '../creation/runtime-managed-worktree-create-types'

type CreateArgs = Omit<RuntimeManagedWorktreeCreateArgs, 'repoSelector' | 'name'>
const baseArgs = (overrides: Partial<CreateArgs> = {}): CreateArgs => ({ ...overrides })

describe('resolveManagedWorktreeCreateStartup', () => {
  it('fails the create when a requested draft start cannot build a launch plan', async () => {
    const draft = vi.fn().mockResolvedValue(null)
    const agent = vi.fn().mockResolvedValue(null)
    await expect(
      resolveManagedWorktreeCreateStartup(
        baseArgs({ startupDraft: 'task text', startupDraftAgent: 'doubao' }),
        [],
        { agent, draft }
      )
    ).rejects.toThrow(/Could not build startup for the selected agent/)
    expect(draft).toHaveBeenCalledOnce()
    expect(agent).not.toHaveBeenCalled()
  })

  it('keeps normal creation when no draft was requested', async () => {
    const draft = vi.fn()
    const agent = vi.fn().mockResolvedValue(null)
    const result = await resolveManagedWorktreeCreateStartup(baseArgs(), [], { agent, draft })
    expect(result.effectiveStartup).toBeUndefined()
    expect(result.effectiveDraftPaste).toBeUndefined()
    expect(draft).not.toHaveBeenCalled()
  })

  it('passes through a built draft startup', async () => {
    const startup = {
      command: 'doubao -p -',
      telemetry: { agent: 'doubao', launchSource: 'test' }
    }
    const draft = vi.fn().mockResolvedValue({
      agent: 'doubao',
      startup,
      launchRuntime: new Error('no runtime')
    })
    const result = await resolveManagedWorktreeCreateStartup(
      baseArgs({ startupDraft: 'task text', startupDraftAgent: 'doubao' }),
      [],
      { agent: vi.fn(), draft }
    )
    expect(result.effectiveStartup?.command).toBe('doubao -p -')
  })
})
