// A wrong step here sends somebody another file than the one they accepted, or leaves a declined one behind.
import { mkdtemp, readdir, readFile, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DeliverAgainError } from './connector-deliver-again'
import { answerOffer, dropAllOffers, dropOffers, keepOffer } from './offered-files'

const place = vi.hoisted(() => ({ root: '' }))
vi.mock('../orca-profiles/profile-storage-paths', () => ({
  getProfileUserDataPath: () => place.root
}))

const origin = 'https://connector.example'
const url = `${origin}/files/teams/offered`
const offer = { offerId: 'offer-1', botId: 'bot-1', sessionId: 'chat-1' }
const wanted = { offerId: 'offer-1', url, ticket: 'ticket' }
const open = { origin, isDeleted: () => false }
let file: string

beforeEach(async () => {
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
  const asked: { method?: string; body?: string; length?: string }[] = []
  const request = (async (_url: string, init: RequestInit) => {
    const headers = init.headers as Record<string, string>
    const body = init.body ? Buffer.from(init.body as Uint8Array).toString() : undefined
    asked.push({ method: init.method, body, length: headers['content-length'] })
    return new Response(null, { status })
  }) as typeof fetch
  return { asked, request }
}

it('sends the bytes that were offered, whatever becomes of the file', async () => {
  expect(await keepOffer(offer, file, 4)).toBeNull()
  await writeFile(file, 'plum')
  // Asked again with another file, the card still shows the first.
  expect(await keepOffer(offer, file, 4)).toBeNull()
  const { asked, request } = cloud(204)
  expect(await answerOffer(wanted, open, request)).toBe(true)
  expect(asked).toEqual([{ method: 'PUT', body: 'figs', length: '4' }])
  expect(await left()).toBe(0)
  // Nothing is there any more.
  expect(await answerOffer(wanted, open, request)).toBe(false)
  expect(asked.at(-1)?.method).toBe('DELETE')
})

it('keeps the file for another try, and leaves none once it is over', async () => {
  for (const status of [409, 503]) {
    await keepOffer(offer, file, 4)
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
      const day = new Date(Date.now() - 26 * 60 * 60_000)
      await utimes(join(place.root, 'teams-offers', 'bot-1', 'chat-1', 'offer-1'), day, day)
      await dropOffers()
    }
  ]
  for (const end of ends) {
    await keepOffer(offer, file, 4)
    expect(await left()).toBe(1)
    await end()
    expect(await left()).toBe(0)
  }
})

it('offers no link, no changed file and nothing past its limit, and sends nowhere else', async () => {
  const link = join(place.root, 'link.txt')
  await symlink(file, link)
  expect(await keepOffer(offer, link, 4)).toMatch(/Nothing was offered/)
  expect(await keepOffer(offer, file, 5)).toMatch(/Nothing was offered/)
  expect(await keepOffer({ ...offer, botId: '../x' }, file, 4)).toMatch(/Nothing was offered/)
  expect(await left()).toBe(0)
  for (let n = 0; n < 50; n++) {
    expect(await keepOffer({ ...offer, offerId: `offer-${n}` }, file, 4)).toBeNull()
  }
  expect(await keepOffer({ ...offer, offerId: 'one-more' }, file, 4)).toMatch(/50 files/)
  expect(await left()).toBe(50)
  const { asked, request } = cloud(204)
  const elsewhere = { ...wanted, url: 'https://evil.example/x' }
  expect(await answerOffer(elsewhere, open, request)).toBe(false)
  expect(asked).toEqual([])
  expect(await readFile(file, 'utf8')).toBe('figs')
})
