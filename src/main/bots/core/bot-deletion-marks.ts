// Bots whose delete has begun, saved before anything goes, so the next start finishes one that was cut.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import * as z from 'zod'
import { isFileMissing } from '#shared/errors/errno-code'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { writeSecureFileAsync } from '#shared/secure-storage/secure-file-async-write'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'

const Mark = lazyZodSchema(() =>
  z.object({
    /** Still true with its folder in place: nothing went, and the bot is whole. */
    folderPending: z.boolean(),
    wasPaused: z.boolean(),
    folderPath: z.string(),
    /** The agents' own conversations of its chats, known only while the chats are. */
    conversations: z.array(z.object({ provider: z.string(), providerSessionId: z.string() }))
  })
)
const Marks = lazyZodSchema(() => z.record(z.string(), Mark))

export type BotDeletionMark = z.infer<typeof Mark>

const file = () => join(getProfileUserDataPath(), 'bot-deletions.json')
let writing: Promise<unknown> = Promise.resolve()

export async function readBotDeletionMarks(): Promise<Record<string, BotDeletionMark>> {
  try {
    return Marks.parse(JSON.parse(await readFile(file(), 'utf8')))
  } catch (error) {
    if (!isFileMissing(error)) {
      throw error
    }
    return {}
  }
}

/** On the disk once this resolves; null takes the mark away. */
export function saveBotDeletionMark(botId: string, mark: BotDeletionMark | null): Promise<void> {
  const write = writing.then(async () => {
    const { [botId]: _old, ...marks } = await readBotDeletionMarks()
    const next = mark ? { ...marks, [botId]: mark } : marks
    await writeSecureFileAsync(file(), JSON.stringify(next), { durable: true })
  })
  writing = write.catch(() => undefined)
  return write
}
