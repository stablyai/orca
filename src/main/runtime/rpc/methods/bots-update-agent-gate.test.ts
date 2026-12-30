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
    runtime: {
      parts: {
        bots: { records: { update, list: () => [], workChoices: () => undefined } },
        catalog: { listRepos: () => [] }
      }
    }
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

describe('bots.update chat lifecycle on a shared bot', () => {
  const fields: [string, Parameters<typeof updateBot>[0]['updates']][] = [
    ['fallbackAgents', { fallbackAgents: ['claude'] }],
    ['chatAutoClose', { chatAutoClose: 'off' }],
    ['chatIdleStopMinutes', { chatIdleStopMinutes: 0 }]
  ]

  it.each(fields)('refuses a teammate changing %s', async (_field, updates) => {
    const { context, update } = contextFor({ kind: 'bot-share' })
    await expect(updateBot({ botId: 'bot-1', updates }, context)).rejects.toThrow(
      'Only the owner can change fallback agents or when chats close.'
    )
    expect(update).not.toHaveBeenCalled()
  })

  it.each(fields)('lets the owner change %s', async (_field, updates) => {
    const { context, update } = contextFor(undefined)
    await updateBot({ botId: 'bot-1', updates }, context)
    expect(update).toHaveBeenCalledTimes(1)
  })
})
