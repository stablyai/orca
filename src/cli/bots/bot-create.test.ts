import { describe, expect, it } from 'vitest'
import { BOT_CREATE_HANDLERS } from './bot-create'

function makeContext(entries: Record<string, string | boolean>, isRemote = false) {
  return {
    flags: new Map<string, string | boolean>(Object.entries(entries)),
    json: true,
    client: {
      isRemote,
      call: async () => {
        throw new Error('unexpected RPC call')
      }
    }
  } as never
}

describe('orca bot create validation', () => {
  it('refuses paired/remote targets before issuing any RPC', async () => {
    await expect(
      BOT_CREATE_HANDLERS['bot create'](
        makeContext({ name: 'Triage', purpose: 'Triage bugs.' }, true)
      )
    ).rejects.toThrow(/local Orca/)
  })

  it('rejects unknown --agent values and offer-only flags without --offer', async () => {
    await expect(
      BOT_CREATE_HANDLERS['bot create'](
        makeContext({ name: 'Triage', purpose: 'Triage bugs.', agent: 'not-an-agent' })
      )
    ).rejects.toThrow(/--agent is one of:/)

    const extras: Record<string, string>[] = [
      { on: 'prod' },
      { model: 'gpt-5' },
      { effort: 'high' }
    ]
    for (const extra of extras) {
      await expect(
        BOT_CREATE_HANDLERS['bot create'](
          makeContext({ name: 'Triage', purpose: 'Triage bugs.', ...extra })
        )
      ).rejects.toThrow(/only with --offer/)
    }
  })

  it('resolves the host default agent when --agent is omitted on direct create', async () => {
    const calls: { method: string; params: unknown }[] = []
    await BOT_CREATE_HANDLERS['bot create']({
      flags: new Map<string, string | boolean>(
        Object.entries({ name: 'Triage', purpose: 'Triage bugs.' })
      ),
      json: true,
      client: {
        isRemote: false,
        call: async (method: string, params?: unknown) => {
          calls.push({ method, params })
          if (method === 'bots.agentChoices') {
            return { result: { defaultAgent: 'codex' } }
          }
          return { result: { bot: { id: 'b1', name: 'Triage', folder: 'triage' } } }
        }
      }
    } as never)

    expect(calls.map((c) => c.method)).toEqual(['bots.agentChoices', 'bots.create'])
    expect(calls[1]?.params).toMatchObject({ name: 'Triage', agent: 'codex' })
  })
})
