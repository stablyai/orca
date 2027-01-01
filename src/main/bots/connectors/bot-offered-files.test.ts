// A wrong step here sends somebody another file than the one they accepted, or leaves a declined one behind.
import type * as FsPromises from 'node:fs/promises'
import {
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  symlink,
  utimes,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DeliverAgainError } from '../../connector-cloud/connector-deliver-again'
import { sendingFile } from './bot-note-sent-files'
import { answerOffer, dropAllOffers, dropOffers, keepOffer } from './bot-offered-files'

const place = vi.hoisted(() => ({
  root: '',
  copied: async (_copy: string): Promise<void> => {}
}))
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof FsPromises>()
  const copyFile: typeof real.copyFile = async (from, to, mode) => {
    await real.copyFile(from, to, mode)
    await place.copied(String(to))
  }
  return { ...real, copyFile }
})
vi.mock('../../orca-profiles/profile-storage-paths', () => ({
  getProfileUserDataPath: () => place.root
}))

const origin = 'https://connector.example'
const url = `${origin}/files/teams/offered`
const offer = { offerId: 'offer-1', botId: 'bot-1', sessionId: 'chat-1' }
const wanted = { offerId: 'offer-1', url, ticket: 'ticket' }
const open = { origin, isDeleted: () => false }
let file: string

beforeEach(async () => {
  place.copied = async () => {}
  place.root = await mkdtemp(join(tmpdir(), 'offered-'))
  file = join(place.root, 'plan.txt')
  await writeFile(file, 'figs')
})
afterEach(() => rm(place.root, { recursive: true, force: true }))

const left = async () => {
  const all = await readdir(join(place.root, 'teams-offers'), {
    recursive: true,
    withFileTypes: true
  }).catch(() => [])
  return all.filter((one) => one.isFile()).length
}
function cloud(status: number) {
  const asked: { method?: string; body: string }[] = []
  const request: typeof fetch = async (_url, init) => {
    // Electron sends the length itself, and nothing at all where a header names it.
    if (new Headers(init?.headers).has('content-length')) {
      throw new Error('net::ERR_INVALID_ARGUMENT')
    }
    const body = await new Response(init?.body).text()
    asked.push({ method: init?.method, body })
    return new Response(null, { status })
  }
  return { asked, request }
}

it('sends the bytes that were offered, whatever becomes of the file', async () => {
  expect(await keepOffer(offer, await sendingFile(file), 4)).toBeNull()
  await writeFile(file, 'plum')
  // Asked again with another file, the card still shows the first.
  expect(await keepOffer(offer, await sendingFile(file), 4)).toBeNull()
  const { asked, request } = cloud(204)
  expect(await answerOffer(wanted, open, request)).toBe(true)
  expect(asked).toEqual([{ method: 'PUT', body: 'figs' }])
  expect(await left()).toBe(0)
  // Nothing is there any more.
  expect(await answerOffer(wanted, open, request)).toBe(false)
  expect(asked.at(-1)?.method).toBe('DELETE')
})

it('keeps the file for another try, and leaves none once it is over', async () => {
  for (const status of [409, 503]) {
    await keepOffer(offer, await sendingFile(file), 4)
    await expect(answerOffer(wanted, open, cloud(status).request)).rejects.toThrow(
      DeliverAgainError
    )
    expect(await left()).toBe(1)
  }
  const ends: (() => Promise<unknown>)[] = [
    () => answerOffer({ offerId: 'offer-1' }, open, cloud(500).request),
    () => answerOffer(wanted, { origin, isDeleted: () => true }, cloud(204).request),
    () => dropOffers(({ botId }) => botId === 'bot-1'),
    () => dropOffers(({ sessionId }) => sessionId === 'chat-1'),
    () => dropAllOffers(),
    async () => {
      const day = new Date('2026-12-01T00:00:00Z')
      await utimes(join(place.root, 'teams-offers', 'bot-1', 'chat-1', 'offer-1'), day, day)
      await dropOffers()
    }
  ]
  for (const end of ends) {
    await keepOffer(offer, await sendingFile(file), 4)
    expect(await left()).toBe(1)
    await end()
    expect(await left()).toBe(0)
  }
})

it('keeps a fresh copy while old ones are removed', async () => {
  // On some systems a copy has the age of its file at first.
  place.copied = async (copy) => {
    const day = new Date('2026-12-01T00:00:00Z')
    await utimes(copy, day, day)
    void dropOffers()
    // More looks at the disk than a clean-up takes.
    for (let n = 0; n < 50; n++) {
      await readdir(place.root)
    }
  }
  expect(await keepOffer(offer, await sendingFile(file), 4)).toBeNull()
  await dropOffers()
  expect(await left()).toBe(1)
})

// Windows makes links only for some users.
it.skipIf(process.platform === 'win32')('offers no link', async () => {
  const link = join(place.root, 'link.txt')
  await symlink(file, link)
  expect(await keepOffer(offer, await sendingFile(link), 4)).toMatch(/Nothing was offered/)
})

it('offers no changed file and nothing past its limit, and sends nowhere else', async () => {
  expect(await keepOffer(offer, await sendingFile(file), 5)).toMatch(/Nothing was offered/)
  expect(await keepOffer({ ...offer, botId: '../x' }, await sendingFile(file), 4)).toMatch(
    /Nothing was offered/
  )
  // Another file of the same size took its place after it was announced.
  const announced = await sendingFile(file)
  await rename(file, join(place.root, 'old.txt'))
  await writeFile(file, 'plum')
  expect(await keepOffer(offer, announced, 4)).toMatch(/Nothing was offered/)
  await rename(join(place.root, 'old.txt'), file)
  // Nor is a copy that waits for somebody's answer.
  expect(await keepOffer(offer, await sendingFile(file), 4)).toBeNull()
  const copy = await sendingFile(join(place.root, 'teams-offers', 'bot-1', 'chat-1', 'offer-1'))
  const other = { offerId: 'offer-2', botId: 'bot-1', sessionId: 'chat-2' }
  expect(await keepOffer(other, copy, 4)).toMatch(/Nothing was offered/)
  await dropAllOffers()
  expect(await left()).toBe(0)
  for (let n = 0; n < 49; n++) {
    expect(
      await keepOffer({ ...offer, offerId: `offer-${n}` }, await sendingFile(file), 4)
    ).toBeNull()
  }
  const last = await sendingFile(file)
  const both = ['last', 'one-more'].map((offerId) => keepOffer({ ...offer, offerId }, last, 4))
  expect(await Promise.all(both)).toEqual([null, expect.stringMatching(/50 files/)])
  expect(await left()).toBe(50)
  const { asked, request } = cloud(204)
  const elsewhere = { ...wanted, url: 'https://evil.example/x' }
  expect(await answerOffer(elsewhere, open, request)).toBe(false)
  expect(asked).toEqual([])
  expect(await readFile(file, 'utf8')).toBe('figs')
})
