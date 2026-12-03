import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BOT_CREATE_HANDLERS } from './bot-create'

/** `orca bot create` without --offer: what it asked the host for, and why it stopped. */
async function direct(flags: Map<string, string | boolean>, isRemote = false) {
  const sent: { method: string; params: unknown }[] = []
  const client = {
    isRemote,
    call: async (method: string, params: unknown) => {
      sent.push({ method, params })
      return {
        result: { bot: { id: 'bot-1', name: 'Triage', agent: 'codex', paused: false } }
      }
    }
  }
  const failure = await BOT_CREATE_HANDLERS['bot create']({
    flags,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: no --worktree here, so the handler only uses client.call and isRemote.
    client: client as never,
    cwd: '/',
    json: true,
    rawArgs: []
  }).then(
    () => null,
    (error: unknown) => error
  )
  return { sent, failure }
}

beforeEach(() => {
  vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('orca bot create without --offer', () => {
  it('asks the host to create the bot, with the purpose as its seed', async () => {
    const { sent, failure } = await direct(
      new Map<string, string | boolean>([
        ['name', 'Triage'],
        ['purpose', 'Triage incoming bugs.']
      ])
    )
    expect(failure).toBeNull()
    expect(sent).toEqual([
      {
        method: 'bots.create',
        params: {
          name: 'Triage',
          agent: 'claude',
          seed: { purpose: 'Triage incoming bugs.' }
        }
      }
    ])
  })

  it('keeps --agent when given', async () => {
    const { sent } = await direct(
      new Map<string, string | boolean>([
        ['name', 'Triage'],
        ['purpose', 'Triage incoming bugs.'],
        ['agent', 'codex']
      ])
    )
    expect(sent[0]?.params).toMatchObject({ agent: 'codex' })
  })

  it('fills the name and seed from --template, and asks for the template package', async () => {
    const { sent } = await direct(new Map<string, string | boolean>([['template', 'support']]))
    expect(sent[0]?.params).toMatchObject({
      seed: { purpose: expect.any(String), templateId: 'support' },
      fromTemplate: { id: 'support', skills: expect.any(Array) }
    })
  })

  it('refuses a paired host before asking it, since the opt-in is per computer', async () => {
    const { sent, failure } = await direct(
      new Map<string, string | boolean>([
        ['name', 'Triage'],
        ['purpose', 'Triage incoming bugs.']
      ]),
      true
    )
    expect(sent).toEqual([])
    expect(failure).toMatchObject({ code: 'invalid_argument' })
  })

  it('needs a purpose, since it becomes the first line of SOUL.md', async () => {
    const { sent, failure } = await direct(new Map<string, string | boolean>([['name', 'Triage']]))
    expect(sent).toEqual([])
    expect(failure).toMatchObject({ code: 'invalid_argument' })
  })
})
