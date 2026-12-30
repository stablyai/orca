// Placing a moved chat's conversation on the new computer and taking it back: published only where
// nothing is, each file recorded as the move's only once placed, and undone by its bytes.
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { copyFile, link, lstat, mkdir, readdir, rename, rm, rmdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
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
  /** Grok: the move made the session folder itself (recorded once it did). */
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

/** A hard link: placed only where nothing is, any existing file left untouched. */
async function placeNew(from: string, to: string): Promise<void> {
  await link(from, to).catch((error: unknown) => {
    throw isExists(error) ? new Error('bot-move-transcript-exists') : error
  })
  await rm(from, { force: true })
}

/** Writes a conversation under a name only this move uses (`temp`), then publishes it where nothing
 *  is, never replacing anything: a transcript by a hard link; a session folder by making the folder
 *  exclusively and linking each file into it. Each file, and the folder, is recorded as the move's
 *  only after it was placed: a stop in between leaves a file undo won't touch (the next unpack then
 *  refuses its place, to be cleared by hand), never one undo takes from someone else. */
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
    return
  }
  await rehomeGrokSession({
    agent: agent === 'kimi' ? 'kimi' : 'grok',
    sourceFolder: input.source,
    destination: temp,
    ...homes
  })
  await mkdir(dirname(destination), { recursive: true })
  await mkdir(destination).catch((error: unknown) => {
    throw isExists(error) ? new Error('bot-move-transcript-exists') : error
  })
  input.written.folderMade = true
  await input.owned()
  for (const file of await filesUnder(temp)) {
    const from = join(temp, ...file.split('/'))
    const to = join(destination, ...file.split('/'))
    const sha256 = (await sha256Of(from)) ?? ''
    await mkdir(dirname(to), { recursive: true })
    await placeNew(from, to)
    placed[file] = sha256
    await input.owned()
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
  await rm(written.temp, { recursive: true, force: true })
  const placed = Object.entries(written.placed ?? {})
  for (const [index, [file, sha256]] of placed.entries()) {
    const path = file === '.' ? written.destination : join(written.destination, ...file.split('/'))
    await takeBackFile(path, sha256, `${written.temp}.undo-${index}`)
  }
  if (!isBotMoveFolderChat(written.agent)) {
    return
  }
  const folders = [...new Set(placed.flatMap(([file]) => parentsOf(file)))].sort(
    (left, right) => right.length - left.length
  )
  for (const folder of [
    ...folders.map((relative) => join(written.destination, ...relative.split('/'))),
    ...(written.folderMade ? [written.destination] : [])
  ]) {
    // Not recursive: a folder that isn't empty (another wrote into it) stays, with what it holds.
    await rmdir(folder).catch(() => undefined)
  }
}

function parentsOf(file: string): string[] {
  const parts = file.split('/').slice(0, -1)
  return parts.map((_part, index) => parts.slice(0, index + 1).join('/'))
}
