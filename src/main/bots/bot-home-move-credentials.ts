import { assertBotToolOAuthRefreshIdle } from './bot-tool-oauth-refreshes'
import { readFile, rm } from 'node:fs/promises'
import { resolve } from 'node:path'
import { stageCredentialFile } from '../credentials/credential-file-io'
import { botToolCredentialsPath } from './bot-tool-credentials'
import { announceBotToolCredentialsEnded } from './bot-tool-credential-ended'
import {
  type Entry,
  openEntry,
  parseEnvelopes,
  refuseUnsealedSecrets,
  retiredBotToolHome,
  sealEntry
} from './bot-tool-credential-envelope'

async function readHomeCredentials(folder: string): Promise<string | null> {
  try {
    return await readFile(botToolCredentialsPath(folder), 'utf8')
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return null
    }
    throw error
  }
}
const retired = (to: string) =>
  `${JSON.stringify({ version: 2, credentials: {}, movedTo: resolve(to) })}\n`
export async function botToolCredentialsHomeMoved(from: string, to: string): Promise<boolean> {
  const destination = retiredBotToolHome(await readHomeCredentials(from))
  return destination !== null && resolve(destination) === resolve(to)
}
const write = (
  folder: string,
  text: string,
  expected: string | null,
  hooks: { beforeRename?: () => void; onPublished?: () => void } = {}
) =>
  stageCredentialFile(botToolCredentialsPath(folder), text, {
    durable: true,
    createDirectory: true,
    requirePrivateWindowsFile: true,
    onPublished: hooks.onPublished,
    shouldPublish: async () => {
      if ((await readHomeCredentials(folder)) !== expected) {
        return false
      }
      hooks.beforeRename?.()
      return true
    }
  })
function opened(folder: string, text: string | null): Map<string, Entry> {
  return new Map(
    Object.entries(parseEnvelopes(text)).map(([id, envelope]) => {
      const entry = openEntry(folder, id, envelope)
      if (!entry) {
        throw new Error('A saved tool cannot be unlocked; recovery needs review.')
      }
      return [id, entry]
    })
  )
}
function movedEntry(entry: Entry): Entry {
  const homeRevision = (entry.homeRevision ?? 0) + 1
  if (
    !Number.isSafeInteger(homeRevision) ||
    (entry.kind === 'oauth' &&
      (!Number.isSafeInteger(entry.grant + 1) || !Number.isSafeInteger(entry.revision + 1)))
  ) {
    throw new Error('A saved tool move revision is exhausted; recovery needs review.')
  }
  return entry.kind === 'oauth'
    ? { ...entry, grant: entry.grant + 1, revision: entry.revision + 1, homeRevision }
    : { ...entry, homeRevision }
}
function matchesCopy(
  source: Map<string, Entry>,
  target: Map<string, Entry>,
  legacy = false
): boolean {
  return (
    source.size === target.size &&
    [...source].every(([id, entry]) => {
      const actual = target.get(id)
      return (
        JSON.stringify(actual) === JSON.stringify(movedEntry(entry)) ||
        (legacy &&
          entry.homeRevision === undefined &&
          actual?.homeRevision === undefined &&
          JSON.stringify(actual) === JSON.stringify(entry))
      )
    })
  )
}

/** Reuse retired paths, but never overwrite unrelated active entries. Copies get a new incarnation. */
export async function prepareBotToolCredentialsMove(
  from: string,
  to: string,
  recover = false,
  beforeRename?: () => void
) {
  await assertBotToolOAuthRefreshIdle(from)
  await assertBotToolOAuthRefreshIdle(to)
  const original = await readHomeCredentials(from)
  const destination = await readHomeCredentials(to)
  const entries = opened(from, original)
  let publish = true
  if (destination !== null && retiredBotToolHome(destination) === null) {
    const existing = opened(to, destination)
    if (!recover || !matchesCopy(entries, existing, true)) {
      throw new Error('The saved tools changed during the move; recovery needs review.')
    }
    publish = !matchesCopy(entries, existing)
  }
  if (publish) {
    const credentials = Object.fromEntries(
      [...entries].map(([id, entry]) => {
        refuseUnsealedSecrets(
          entry.kind === 'oauth'
            ? Boolean(
                entry.record &&
                typeof entry.record === 'object' &&
                ('tokens' in entry.record || 'client' in entry.record)
              )
            : Object.keys(entry.headers).length > 0
        )
        return [id, sealEntry(to, id, movedEntry(entry)).envelope]
      })
    )
    if (
      !(await write(to, `${JSON.stringify({ version: 2, credentials })}\n`, destination, {
        beforeRename
      }))
    ) {
      throw new Error('The saved tools changed during the move; recovery needs review.')
    }
  }
  const prepared = await readHomeCredentials(to)
  return {
    async commit() {
      if (
        !(await write(from, retired(to), original, {
          onPublished: () => announceBotToolCredentialsEnded(from, entries.keys())
        }))
      ) {
        throw new Error('The saved tools changed during the move; recovery needs review.')
      }
    },
    async rollback() {
      if ((await readHomeCredentials(to)) !== prepared) {
        throw new Error('The saved tools changed during the move; recovery needs review.')
      }
      if (destination !== null) {
        if (!(await write(to, destination, prepared))) {
          throw new Error('The saved tools changed during the move; recovery needs review.')
        }
      } else {
        await rm(botToolCredentialsPath(to), { force: true })
      }
    }
  }
}

/** Before cutover, keep the original active entries; after cutover, stage a reverse migration. */
export async function prepareBotToolCredentialsRollback(
  from: string,
  to: string,
  { stagedOnly = false } = {}
) {
  await assertBotToolOAuthRefreshIdle(from)
  await assertBotToolOAuthRefreshIdle(to)
  const original = await readHomeCredentials(from)
  const destination = await readHomeCredentials(to)
  if (retiredBotToolHome(original) !== null) {
    if (stagedOnly) {
      throw new Error('The original tool home was retired; recovery needs review.')
    }
    return prepareBotToolCredentialsMove(to, from, true)
  }
  if (destination === null || retiredBotToolHome(destination) !== null) {
    return undefined
  }
  const source = opened(from, original)
  const target = opened(to, destination)
  if (!stagedOnly && matchesCopy(target, source)) {
    return prepareBotToolCredentialsMove(to, from, true)
  }
  if (!matchesCopy(source, target, !stagedOnly)) {
    throw new Error('The saved tools changed during the move; recovery needs review.')
  }
  return {
    async commit() {
      if (
        (await readHomeCredentials(from)) !== original ||
        !(await write(to, retired(from), destination, {
          onPublished: () => announceBotToolCredentialsEnded(to, target.keys())
        }))
      ) {
        throw new Error('The saved tools changed during the move; recovery needs review.')
      }
    }
  }
}

/** Retired paths remain reserved for their original bot and rollback, never a new bot. */
export async function botToolCredentialsHomeRetired(folder: string): Promise<boolean> {
  const text = await readHomeCredentials(folder)
  if (text === null) {
    return false
  }
  // Allocation reserves any retirement marker. Move and rollback still validate its shape strictly.
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return true
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return true
  }
  return 'movedTo' in value
}
