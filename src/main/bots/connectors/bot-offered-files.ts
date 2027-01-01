// Files a bot offered to somebody in Teams. Each waits here, on the bot's computer, as a copy of exactly what was
// offered, until that person answers. The copy is the only record of the offer:
// <profile>/teams-offers/<bot>/<chat>/<offer>.
import { constants } from 'node:fs'
import { copyFile, mkdir, readdir, readFile, rm, stat, utimes } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { restrictWindowsDirectoryAsync } from '#shared/secure-storage/secure-path-windows-acl'
import { mayBeSentFrom, offersFolder, sendingFile, type SendingFile } from './bot-note-sent-files'
import { cancelUnreadResponseBody } from '../../lib/unread-response-body'
import { mainSessionFetch } from '../../network/main-session-fetch'
import { DeliverAgainError } from '../../connector-cloud/connector-deliver-again'

type Offer = { offerId: string; botId: string; sessionId: string }
type Kept = Offer & { path: string; at: number }
// Without an address the person declined.
type FileWanted = { offerId: string; url?: string; ticket?: string }

const MOST_KEPT = 50
// A little longer than the card can be answered.
const KEPT_MS = 25 * 60 * 60_000
const SEND_WITHIN_MS = 60_000
const PLAIN_ID = /^[\w-]{1,128}$/

const namesIn = (folder: string): Promise<string[]> => readdir(folder).catch(() => [])

async function keptOffers(): Promise<Kept[]> {
  const root = offersFolder()
  const kept: Kept[] = []
  for (const botId of await namesIn(root)) {
    for (const sessionId of await namesIn(join(root, botId))) {
      for (const offerId of await namesIn(join(root, botId, sessionId))) {
        const path = join(root, botId, sessionId, offerId)
        const at = (await stat(path).catch(() => null))?.mtimeMs
        if (at !== undefined) {
          kept.push({ offerId, botId, sessionId, path, at })
        }
      }
    }
  }
  return kept
}

let line: Promise<unknown> = Promise.resolve()

// Copies come and go one after the other: two never pass the limit together, and none is taken for an old
// one, or written after a sign-out, while it is being made.
function inLine<T>(work: () => Promise<T>): Promise<T> {
  const done = line.then(work)
  line = done.catch(() => undefined)
  return done
}

/** Removes the offers that are over, and those `gone` names: of a deleted bot or chat. */
export const dropOffers = (gone?: (offer: Offer) => boolean): Promise<void> =>
  inLine(() => drop(gone))

async function drop(gone: (offer: Offer) => boolean = () => false): Promise<void> {
  const over = Date.now() - KEPT_MS
  for (const offer of await keptOffers()) {
    if (offer.at < over || gone(offer)) {
      await rm(offer.path, { force: true })
    }
  }
}

/** Another account's files never wait under this one. */
export const dropAllOffers = (): Promise<void> =>
  inLine(() => rm(offersFolder(), { recursive: true, force: true }))

/** Keeps the bytes the person is asked about; why not, where they can't be kept. `file` is as it was before
 *  anything was announced. */
export const keepOffer = (...asked: Parameters<typeof keep>): ReturnType<typeof keep> =>
  inLine(() => keep(...asked))

async function keep(
  offer: Offer,
  { path, version }: SendingFile,
  size: number
): Promise<string | null> {
  const refused = "Nothing was offered: that file can't be read, or it changed just now."
  if (![offer.offerId, offer.botId, offer.sessionId].every((id) => PLAIN_ID.test(id))) {
    return refused
  }
  await drop()
  const kept = await keptOffers()
  // Asked again, the first bytes stay: the card is about them.
  if (kept.some(({ offerId }) => offerId === offer.offerId)) {
    return null
  }
  if (kept.length >= MOST_KEPT) {
    return `Nothing was offered: ${MOST_KEPT} files already wait for an answer in Teams. Try again once some were answered.`
  }
  if (!version || !(await mayBeSentFrom(offer.sessionId, path))) {
    return refused
  }
  const root = offersFolder()
  const copy = join(root, offer.botId, offer.sessionId, offer.offerId)
  try {
    await mkdir(dirname(copy), { recursive: true, mode: 0o700 })
    await restrictWindowsDirectoryAsync(root)
    await copyFile(path, copy, constants.COPYFILE_EXCL)
    // A copy can keep the age of its file.
    await utimes(copy, new Date(), new Date())
    const after = await sendingFile(path)
    if (after.version === version && (await stat(copy)).size === size) {
      return null
    }
  } catch (error) {
    console.warn('[bots] could not keep a file offered in Teams', error)
  }
  await rm(copy, { force: true })
  return refused
}

/** The person answered: sends the file to Orca Cloud, which names an offer and never a path, or says that it is
 *  gone. False where it didn't arrive. */
export async function answerOffer(
  { offerId, url, ticket }: FileWanted,
  { origin, isDeleted }: { origin: string; isDeleted: (offer: Offer) => boolean },
  request: typeof fetch = mainSessionFetch
): Promise<boolean> {
  await dropOffers(isDeleted)
  const offer = (await keptOffers()).find((kept) => kept.offerId === offerId)
  const forget = () => (offer ? rm(offer.path, { force: true }) : Promise.resolve())
  if (!url || !ticket) {
    await forget()
    return true
  }
  if (new URL(url).origin !== origin) {
    return false
  }
  const bytes = offer ? await readFile(offer.path).catch(() => null) : null
  const response = await request(url, {
    method: bytes ? 'PUT' : 'DELETE',
    headers: { authorization: `Bearer ${ticket}` },
    ...(bytes ? { body: new Uint8Array(bytes) } : {}),
    redirect: 'error',
    signal: AbortSignal.timeout(SEND_WITHIN_MS)
  }).catch(() => null)
  const status = response?.status ?? 0
  if (response) {
    await cancelUnreadResponseBody(response)
  }
  // The cloud hands the delivery out again while there is time.
  if (!response || status === 408 || status === 409 || status === 429 || status >= 500) {
    throw new DeliverAgainError('offered_file_not_sent')
  }
  await forget()
  return bytes !== null && response.ok
}
