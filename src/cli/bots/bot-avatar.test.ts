import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { HandlerContext } from '../dispatch/dispatch'
import { BOT_AVATAR_HANDLERS } from './bot-avatar'

const PNG = 'iVBORw0KGgoAAAANSUhEUg=='
const UPLOADED = { id: 'bot:a', name: 'Fixture', avatar: 'upload:aaaa' }

let output: ReturnType<typeof vi.spyOn>
beforeEach(() => {
  output = vi.spyOn(console, 'log').mockImplementation(() => {})
})
afterEach(() => output.mockRestore())

async function readAvatar(bot: object, read: object) {
  const client = {
    call: async (method: string) => ({
      id: 'request',
      ok: true,
      result: method === 'bots.list' ? { bots: [bot] } : read,
      _meta: { runtimeId: 'host' }
    })
  }
  const flags = new Map([['bot', 'bot:a']])
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only these fields.
  const context = { flags, client, json: true } as unknown as HandlerContext
  await BOT_AVATAR_HANDLERS['bot avatar'](context)
  return JSON.parse(output.mock.lastCall![0]).result
}

it('never pairs image bytes with the label of another picture', async () => {
  await expect(readAvatar(UPLOADED, { png: PNG, avatar: 'upload:bbbb' })).rejects.toMatchObject({
    code: 'bot_avatar_changed'
  })
  await expect(
    readAvatar({ ...UPLOADED, avatar: 'mascot:D1' }, { png: PNG, avatar: 'upload:bbbb' })
  ).rejects.toMatchObject({ code: 'bot_avatar_changed' })
  expect(await readAvatar(UPLOADED, { png: PNG, avatar: 'upload:aaaa' })).toMatchObject({
    kind: 'upload',
    avatar: 'upload:aaaa',
    image: { mimeType: 'image/png', base64: PNG }
  })
})

it('reads a host too old to send a label or revision', async () => {
  expect(await readAvatar(UPLOADED, { png: PNG })).toMatchObject({
    avatar: 'upload:aaaa',
    image: { mimeType: 'image/png', base64: PNG }
  })
})

it('changes the revision with the color, which keeps the same avatar reference', async () => {
  const mascot = { ...UPLOADED, avatar: 'mascot:D1' }
  const read = { png: null, avatar: null }
  const plain = await readAvatar(mascot, read)
  const recolored = await readAvatar({ ...mascot, avatarColor: '#c9b8e8' }, read)
  expect(plain).toMatchObject({ kind: 'mascot', avatar: 'mascot:D1', image: null })
  expect(recolored.avatar).toBe('mascot:D1')
  expect(recolored.revision).not.toBe(plain.revision)
})
