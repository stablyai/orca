import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BOT_AVATAR_SET_METHOD } from './bots-avatar-set'

const generate = vi.hoisted(() => vi.fn())
vi.mock('../../../avatar-generation/bot-picture-generation', () => ({
  generateBotPicture: generate
}))
vi.mock('../../../bots/bot-session-tabs', () => ({
  botOfSession: (_bots: unknown, sessionId: string) =>
    sessionId === 'ranger-chat' ? { id: 'ranger', name: 'Ranger' } : null
}))

/** A PNG header naming a 512 px square: what the upload validator reads. */
const png = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000002000000020008060000000000000000',
  'hex'
)

describe('bots.avatar.set', () => {
  const folders: string[] = []
  afterEach(async () => {
    await Promise.all(folders.splice(0).map((folder) => rm(folder, { recursive: true })))
  })

  function call(params: Record<string, unknown>, pairedDeviceId?: string) {
    const setAvatarImage = vi.fn(async (botId: string) => ({ id: botId, name: botId }))
    const bots = [
      { id: 'ranger', name: 'Ranger' },
      { id: 'scout', name: 'Scout' }
    ]
    const runtime = {
      bots: {
        assertEnabled: () => {},
        enabled: () => true,
        list: () => bots,
        setAvatarImage,
        generationRevision: async () => ({ revision: 3, epoch: 'start' })
      },
      lookAround: { botOfLook: (id: string) => (id === 'ranger-look' ? 'ranger' : null) },
      requireStore: () => ({ getSettings: () => ({}) }),
      getCommitMessageAgentEnvironmentResolvers: () => undefined
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each case passes schema-shaped params.
    const done = BOT_AVATAR_SET_METHOD.handler(params as never, {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only runtime.bots here.
      runtime: runtime as never,
      pairedDeviceId
    })
    return { done: Promise.resolve(done), setAvatarImage }
  }

  it('lets a bot set only its own picture, and its owner any bot’s', async () => {
    const image = png.toString('base64')
    const other = call({ botId: 'scout', callerSessionId: 'ranger-chat', image })
    await expect(other.done).rejects.toThrow('A bot can change only its own picture.')
    expect(other.setAvatarImage).not.toHaveBeenCalled()

    const look = call({ botId: 'scout', callerSessionId: 'ranger-look', image })
    await expect(look.done).rejects.toThrow('A bot can change only its own picture.')

    const own = call({ callerSessionId: 'ranger-chat', image })
    await own.done
    expect(own.setAvatarImage.mock.calls[0]?.[0]).toBe('ranger')

    const owner = call({ botId: 'scout', image })
    await owner.done
    expect(owner.setAvatarImage.mock.calls[0]?.[0]).toBe('scout')
  })

  it('saves a generated picture only over the one it started from', async () => {
    generate.mockResolvedValue({ agent: 'codex', image: png })
    const made = call({ callerSessionId: 'ranger-chat', description: 'a fox' })
    await made.done
    expect(made.setAvatarImage.mock.calls[0]?.slice(2)).toEqual([3, 'start'])
  })

  it('never reads a path a paired computer names', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'orca-avatar-set-'))
    folders.push(folder)
    const path = join(folder, 'picture.png')
    await writeFile(path, png)
    const paired = call({ botId: 'scout', path }, 'phone')
    await expect(paired.done).rejects.toThrow('not a path')
    expect(paired.setAvatarImage).not.toHaveBeenCalled()
  })
})
