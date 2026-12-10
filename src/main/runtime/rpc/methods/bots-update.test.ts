import { describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../shared/bot-types'
import type { RpcContext } from '../core'

const offered = vi.hoisted(() => ({ agents: new Set<string>() }))
vi.mock('./bots-agent-choices', () => ({
  hostOffersNewChatAgent: async (_runtime: unknown, agent: string) => offered.agents.has(agent)
}))
vi.mock('../../../bots/bot-home', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  botHomeFolder: () => '/fixture-home'
}))
vi.mock('../../../bots/bot-own-skills', () => ({ linkBotOwnSkills: async () => undefined }))
vi.mock('../../../bots/team-share/bot-share-scoped-view', () => ({
  botShareScopedView: () => null
}))
vi.mock('../../../bots/team-share/bot-share-chats', () => ({ botShareScopeOf: () => null }))

import { updateBot } from './bots-update'

function contextFor(current: Bot, moved: number) {
  const update = vi.fn(
    async (_id: string, edit: unknown, onMoved?: (moved: number) => void): Promise<Bot> => {
      if (typeof edit === 'function') {
        edit(current)
      }
      onMoved?.(moved)
      return { ...current, agent: 'antigravity' }
    }
  )
  const runtime = { bots: { list: () => [current], update } }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a stand-in with only the runtime parts updateBot reads for an agent change.
  return { context: { runtime } as unknown as RpcContext, update }
}

describe('bots.update agent change', () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: updateBot reads only id and agent from it.
  const current = { id: 'bot:fixture', agent: 'codex' } as Bot

  it('reports how many pinned automations moved', async () => {
    offered.agents = new Set(['antigravity'])
    const { context } = contextFor(current, 3)
    const result = await updateBot(
      { botId: current.id, updates: { agent: 'antigravity' } },
      context
    )
    expect(result).toMatchObject({ movedAutomations: 3 })
  })

  it('refuses an agent this computer cannot start, before saving anything', async () => {
    offered.agents = new Set()
    const { context, update } = contextFor(current, 0)
    await expect(
      updateBot({ botId: current.id, updates: { agent: 'antigravity' } }, context)
    ).rejects.toThrow("antigravity isn't installed")
    expect(update).not.toHaveBeenCalled()
  })
})
