import { createHash } from 'node:crypto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { HandlerContext } from '../dispatch/dispatch'
import { BOT_AVATAR_HANDLERS } from './bot-avatar'

const PNG = 'iVBORw0KGgoAAAANSUhEUg=='
// As a host names it: the start of the file's SHA-256.
const LABEL = `upload:${createHash('sha256').update(Buffer.from(PNG, 'base64')).digest('hex').slice(0, 16)}`
const UPLOADED = { id: 'bot:a', name: 'Fixture', avatar: LABEL }
const OTHER = 'upload:0123456789abcdef'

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
  await expect(readAvatar(UPLOADED, { png: PNG, avatar: OTHER })).rejects.toMatchObject({
    code: 'bot_avatar_changed'
  })
  await expect(
    readAvatar({ ...UPLOADED, avatar: 'mascot:D1' }, { png: PNG, avatar: OTHER })
  ).rejects.toMatchObject({ code: 'bot_avatar_changed' })
  expect(await readAvatar(UPLOADED, { png: PNG, avatar: LABEL })).toMatchObject({
    kind: 'upload',
    avatar: LABEL,
    image: { mimeType: 'image/png', base64: PNG }
  })
})

it('reads a host too old to send a label or revision', async () => {
  expect(await readAvatar(UPLOADED, { png: PNG })).toMatchObject({
    avatar: LABEL,
    image: { mimeType: 'image/png', base64: PNG }
  })
})

it('refuses bytes that are not the labelled picture, which the host cannot always tell', async () => {
  // The picture changed between the two reads of a host that sends no label.
  await expect(readAvatar({ ...UPLOADED, avatar: OTHER }, { png: PNG })).rejects.toMatchObject({
    code: 'bot_avatar_changed'
  })
  await expect(
    readAvatar({ ...UPLOADED, avatar: 'mascot:D1' }, { png: PNG })
  ).rejects.toMatchObject({ code: 'bot_avatar_changed' })
  // A failed upload wrote its bytes and kept the old label.
  await expect(
    readAvatar({ ...UPLOADED, avatar: OTHER }, { png: PNG, avatar: OTHER })
  ).rejects.toMatchObject({ code: 'bot_avatar_changed' })
})

it('never reports an upload its host cannot read as a bot without an image', async () => {
  // Missing, or left empty by a host that stopped while writing it.
  for (const png of [null, '']) {
    await expect(readAvatar(UPLOADED, { png, avatar: LABEL })).rejects.toMatchObject({
      code: 'bot_avatar_unavailable'
    })
  }
})

it('changes the revision with the bytes under a label from before content hashes', async () => {
  const migrated = { ...UPLOADED, avatar: 'upload:migrated-1700000000' }
  const read = { png: PNG, avatar: migrated.avatar }
  const first = await readAvatar(migrated, read)
  expect(first.image.base64).toBe(PNG)
  const replaced = Buffer.concat([Buffer.from(PNG, 'base64'), Buffer.from([1])]).toString('base64')
  const second = await readAvatar(migrated, { ...read, png: replaced })
  expect(second.avatar).toBe(first.avatar)
  expect(second.revision).not.toBe(first.revision)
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
