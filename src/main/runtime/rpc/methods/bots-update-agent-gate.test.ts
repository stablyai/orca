import { describe, expect, it, vi } from 'vitest'
import type { RpcContext } from '../core'
import { updateBot } from './bots-update'

function contextFor(callerScope: unknown) {
  const update = vi.fn(async () => ({
    id: 'bot-1',
    name: 'Reviewer',
    paused: false,
    agent: 'codex'
  }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: updateBot reads only these members on these inputs.
  const context = {
    callerScope,
    runtime: { bots: { update }, listRepos: () => [] }
  } as unknown as RpcContext
  return { context, update }
}

describe('bots.update default agent', () => {
  it.each([
    ['agent', { agent: 'codex' as const }],
    ['launch', { launch: null }]
  ])('refuses a teammate changing %s on a shared bot', async (_field, updates) => {
    const { context, update } = contextFor({ kind: 'bot-share' })
    await expect(updateBot({ botId: 'bot-1', updates }, context)).rejects.toThrow(
      'Only the owner can change the default agent or model.'
    )
    expect(update).not.toHaveBeenCalled()
  })
})
