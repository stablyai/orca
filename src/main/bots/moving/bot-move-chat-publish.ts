// Placing a moved chat's conversation on the new computer and taking it back: published only where
// nothing is, each file recorded as the move's only once placed, and undone by its bytes.
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { copyFile, link, lstat, mkdir, readdir, rename, rm, rmdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { isFileMissing } from '#shared/errors/errno-code'
import {
  type BotMoveChatAgent,
  isBotMoveFolderChat,
  isExists,
  rehomeClaudeTranscript,
  rehomeGrokSession,
  reserveBotMoveChat
} from './bot-move-chats'

export type BotMoveWrittenChat = {
  agent: BotMoveChatAgent
  /** Named for this move only: always the move's to remove. */
  temp: string
  destination: string
  /** What the move placed, by SHA-256, each recorded only once placed: a transcript's own (`.`), a
   *  session folder's by relative path. Undo removes a file only while it still holds those bytes
   *  (an inode can be reused once a file is deleted). */
  placed?: Record<string, string>
  /** The session folder is the move's: recorded once nothing was there, just before it is made. */
  folderMade?: boolean
}

async function sha256Of(path: string): Promise<string | null> {
  const hash = createHash('sha256')
  try {
    await pipeline(createReadStream(path), hash)
    return hash.digest('hex')
  } catch {
    return null
  }
}

async function filesUnder(folder: string, prefix = ''): Promise<string[]> {
  const out: string[] = []
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name
    out.push(
      ...(entry.isDirectory() ? await filesUnder(join(folder, entry.name), relative) : [relative])
    )
  }
  return out
}

/** A hard link: placed only where nothing is, any existing file left untouched. The caller removes
 *  `from` once the placement is recorded; until then the shared file is what shows it is the move's. */
async function placeNew(from: string, to: string): Promise<void> {
  await link(from, to).catch((error: unknown) => {
    throw isExists(error) ? new Error('bot-move-transcript-exists') : error
  })
}

async function statOrNull(path: string) {
  return lstat(path, { bigint: true }).catch((error: unknown) => {
    if (isFileMissing(error)) {
      return null
    }
    throw error
  })
}

/** Takes back a file placed just before a crash, unrecorded: only while it is the very file still
 *  at the move's own `from`, so another's is never taken, not even one with the same bytes. */
async function takeBackUnrecorded(from: string, to: string): Promise<void> {
  const [own, there] = await Promise.all([statOrNull(from), statOrNull(to)])
  if (own?.isFile() && there && own.ino !== 0n && own.ino === there.ino && own.dev === there.dev) {
    await rm(to, { force: true })
  }
}

/** Writes a conversation under a name only this move uses (`temp`), then publishes it where nothing
 *  is, never replacing anything: a transcript by a hard link; a session folder by making the folder
 *  exclusively and linking each file into it. Each file is recorded as the move's only after it was
 *  placed, and stays under `temp` too until then, which is how undo knows one a crash left between. */
export async function publishBotMoveChat(input: {
  source: string
  written: BotMoveWrittenChat
  oldHome: string
  newHome: string
  owned: () => Promise<void>
}): Promise<void> {
  const { agent, temp, destination } = input.written
  const homes = { oldHome: input.oldHome, newHome: input.newHome }
  const placed: Record<string, string> = {}
  input.written.placed = placed
  if (!isBotMoveFolderChat(agent)) {
    if (agent !== 'codex') {
      await rehomeClaudeTranscript({ sourcePath: input.source, destinationPath: temp, ...homes })
    } else {
      await reserveBotMoveChat(agent, temp)
      await copyFile(input.source, temp)
    }
    const sha256 = (await sha256Of(temp)) ?? ''
    try {
      await placeNew(temp, destination)
    } catch (error) {
      // A Codex fork's parent may already be here (a chat moved back): the same bytes are kept.
      if (agent !== 'codex' || (await sha256Of(destination)) !== sha256) {
        throw error
      }
      await rm(temp, { force: true })
      return
    }
    placed['.'] = sha256
    await input.owned()
    await rm(temp, { force: true })
    return
  }
  await rehomeGrokSession({
    agent: agent === 'kimi' ? 'kimi' : 'grok',
    sourceFolder: input.source,
    destination: temp,
    ...homes
  })
  await mkdir(dirname(destination), { recursive: true })
  if (await statOrNull(destination)) {
    throw new Error('bot-move-transcript-exists')
  }
  input.written.folderMade = true
  await input.owned()
  await mkdir(destination).catch(async (error: unknown) => {
    if (!isExists(error)) {
      throw error
    }
    input.written.folderMade = false
    await input.owned()
    throw new Error('bot-move-transcript-exists')
  })
  for (const file of await filesUnder(temp)) {
    const from = join(temp, ...file.split('/'))
    const to = join(destination, ...file.split('/'))
    const sha256 = (await sha256Of(from)) ?? ''
    await mkdir(dirname(to), { recursive: true })
    await placeNew(from, to)
    placed[file] = sha256
    await input.owned()
    await rm(from, { force: true })
  }
  await rm(temp, { recursive: true, force: true })
}

/** Takes one placed file back: moved aside first (an atomic step nothing can slip into), checked
 *  there, and removed only if it holds the move's bytes; anything else goes back where it was. If
 *  something new took its place meanwhile, this fails naming the aside file, so nothing is lost and
 *  undo can run again (an aside file left by an earlier run is checked first). */
async function takeBackFile(path: string, sha256: string, aside: string): Promise<void> {
  const pending = await lstat(aside).then(
    () => true,
    () => false
  )
  if (!pending) {
    // Only a file that is already gone counts as taken back; any other failure keeps the record.
    const moved = await rename(path, aside).then(
      () => true,
      (error: unknown) => {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
          return false
        }
        throw error
      }
    )
    if (!moved) {
      return
    }
  }
  if ((await sha256Of(aside)) === sha256) {
    await rm(aside, { force: true })
    return
  }
  await link(aside, path).catch((error: unknown) => {
    throw isExists(error)
      ? new Error(`bot-move-undo-conflict: another file waits at ${aside}`)
      : error
  })
  await rm(aside, { force: true })
}

/** Takes back one `publishBotMoveChat`, never anything another put there: the move-named temp
 *  always; each file the move recorded placing, by `takeBackFile`; a session folder the move made,
 *  only if that leaves it empty. */
export async function unpublishBotMoveChat(written: BotMoveWrittenChat): Promise<void> {
  const placed = Object.entries(written.placed ?? {})
  const recorded = new Set(placed.map(([file]) => file))
  const folderChat = isBotMoveFolderChat(written.agent)
  const waiting = folderChat
    ? written.folderMade
      ? await filesUnder(written.temp).catch((error: unknown) => {
          if (isFileMissing(error)) {
            return []
          }
          throw error
        })
      : []
    : ['.']
  for (const file of waiting.filter((name) => !recorded.has(name))) {
    const parts = file === '.' ? [] : file.split('/')
    await takeBackUnrecorded(join(written.temp, ...parts), join(written.destination, ...parts))
  }
  for (const [index, [file, sha256]] of placed.entries()) {
    const path = file === '.' ? written.destination : join(written.destination, ...file.split('/'))
    await takeBackFile(path, sha256, `${written.temp}.undo-${index}`)
  }
  const folders = [...new Set([...recorded, ...waiting].flatMap(parentsOf))].sort(
    (left, right) => right.length - left.length
  )
  for (const folder of [
    ...folders.map((relative) => join(written.destination, ...relative.split('/'))),
    ...(folderChat && written.folderMade ? [written.destination] : [])
  ]) {
    // Not recursive: a folder that isn't empty (another wrote into it) stays, with what it holds.
    await rmdir(folder).catch(() => undefined)
  }
  // Last: until all is taken back, it is what shows an unrecorded file is the move's.
  await rm(written.temp, { recursive: true, force: true })
}

function parentsOf(file: string): string[] {
  const parts = file.split('/').slice(0, -1)
  return parts.map((_part, index) => parts.slice(0, index + 1).join('/'))
}
