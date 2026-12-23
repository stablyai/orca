import { randomUUID } from 'node:crypto'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import * as z from 'zod'
import { renameFileWithWindowsRetryAsync } from '../../../../../shared/file-write/windows-retry-file-operations'
import { getAppEnvironment } from '../../../../../shared/app-lifecycle/app-environment'
import { isDefinitiveAbsence } from '../../../../../shared/errors/definitive-filesystem-absence'
import { lazyZodSchema } from '../../../../../shared/schema/lazy-zod-schema'

const linksSchema = lazyZodSchema(() => z.record(z.string(), z.string()))
const file = () => join(getAppEnvironment().getPath('userData'), 'voice-chats.json')
let saving: Promise<void> = Promise.resolve()

async function read(): Promise<Record<string, string>> {
  let text: string
  try {
    text = await readFile(file(), 'utf8')
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return {}
    }
    // Saving over links that could not be read would lose them.
    throw error
  }
  try {
    return linksSchema.parse(JSON.parse(text))
  } catch {
    return {}
  }
}

/** The Codex chat that voice from `chatId` last used. */
export async function linkedVoiceChat(chatId: string): Promise<string | undefined> {
  return (await read())[chatId]
}

async function save(chatId: string, voiceSessionId: string): Promise<void> {
  const next = `${file()}.${randomUUID()}.tmp`
  try {
    await writeFile(
      next,
      JSON.stringify({ ...(await read()), [chatId]: voiceSessionId }, null, 2),
      { mode: 0o600 }
    )
    await renameFileWithWindowsRetryAsync(next, file())
  } finally {
    await rm(next, { force: true })
  }
}

/** One at a time, so chats linked together keep each other's entry. */
export function linkVoiceChat(chatId: string, voiceSessionId: string): Promise<void> {
  const saved = saving.then(() => save(chatId, voiceSessionId))
  saving = saved.catch(() => {})
  return saved
}
