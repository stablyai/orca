import { lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import * as z from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import {
  BOT_CHAT_DOCUMENTS_CONFIG,
  BOT_CHAT_NOTE,
  BOT_CHAT_NOTE_BODY,
  BOT_CHAT_RECORDS_DIRECTORY,
  BOT_CHAT_RESULTS,
  meetingNoteBody,
  type BotChatDocuments
} from '../../shared/bots/bot-chat-documents'
import { reconcileBotResults } from './bot-chat-results'
import { errnoCodeOrUnknown } from '../../shared/errors/errno-code'

const Config = lazyZodSchema(() =>
  z
    .object({
      version: z.literal(1),
      sourceDirectory: z.string().min(1),
      homeSource: z.string().min(1).optional(),
      legacyHomeSessionId: z
        .string()
        .regex(/^[a-zA-Z0-9_-]+$/u)
        .optional(),
      trailingBrowserTabId: z.string().min(1).optional()
    })
    .strict()
)

async function textIfPresent(path: string): Promise<string | null> {
  try {
    if (!(await lstat(path)).isFile()) {
      throw new Error('Conversation document is not a regular file')
    }
    return await readFile(path, 'utf8')
  } catch (error) {
    if (errnoCodeOrUnknown(error) === 'ENOENT') {
      return null
    }
    throw error
  }
}

async function ensureDirectory(root: string, path: string): Promise<void> {
  const rel = relative(root, path)
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error('Conversation documents escaped their configured root')
  }
  let current = root
  for (const part of rel.split(sep).filter(Boolean)) {
    current = join(current, part)
    await mkdir(current).catch((error) => {
      if (errnoCodeOrUnknown(error) !== 'EEXIST') {
        throw error
      }
    })
    if (!(await lstat(current)).isDirectory()) {
      throw new Error('Conversation document directory is not a real directory')
    }
  }
}

async function createOnly(path: string, content: string): Promise<void> {
  await writeFile(path, content, { flag: 'wx' }).catch((error) => {
    if (errnoCodeOrUnknown(error) !== 'EEXIST') {
      throw error
    }
  })
  if (!(await lstat(path)).isFile()) {
    throw new Error('Conversation document is not a regular file')
  }
}

async function prepareMeetingNote(
  home: string,
  workspaceHome: string,
  sourceRoot: string,
  legacySource: string,
  legacyHomeSessionId: string | null,
  sessionId: string,
  isHome: boolean
): Promise<string> {
  if (!/^[a-zA-Z0-9_-]+$/u.test(sessionId)) {
    throw new Error('Invalid conversation id')
  }
  const legacy = sessionId === legacyHomeSessionId
  const suffix = legacy ? [] : [BOT_CHAT_RECORDS_DIRECTORY, sessionId]
  const sourceDirectory = join(sourceRoot, ...suffix)
  const bodyDirectory = join(home, ...suffix)
  const sourcePath = legacy ? legacySource : join(sourceDirectory, BOT_CHAT_NOTE)
  const bodyPath = join(bodyDirectory, BOT_CHAT_NOTE_BODY)
  if (sourcePath === bodyPath || sourcePath === join(home, BOT_CHAT_RESULTS)) {
    throw new Error('Meeting note source must be separate from the displayed documents')
  }
  await ensureDirectory(sourceRoot, sourceDirectory)
  await ensureDirectory(home, bodyDirectory)
  await createOnly(
    sourcePath,
    `---\n${isHome ? 'home_chat_id' : 'chat_id'}: ${JSON.stringify(sessionId)}\n---\n`
  )
  if ((await textIfPresent(bodyPath)) === null) {
    await createOnly(bodyPath, meetingNoteBody(await readFile(sourcePath, 'utf8')))
  }
  return join(workspaceHome, ...suffix, BOT_CHAT_NOTE_BODY)
}

export async function prepareBotChatDocuments(
  homeFolder: string,
  sessionId?: string,
  isHome = false
): Promise<BotChatDocuments | null> {
  const raw = await textIfPresent(join(homeFolder, BOT_CHAT_DOCUMENTS_CONFIG))
  if (raw === null) {
    return null
  }
  const config = Config.parse(JSON.parse(raw))
  const workspaceHome = resolve(homeFolder)
  const home = await realpath(workspaceHome)
  const sourceRoot = await realpath(resolve(home, config.sourceDirectory))
  const legacySource = resolve(sourceRoot, config.homeSource ?? BOT_CHAT_NOTE)
  if (dirname(legacySource) !== sourceRoot) {
    throw new Error('Home meeting note must be in sourceDirectory')
  }
  const original = await textIfPresent(legacySource)
  const head = original?.slice(0, original.length - meetingNoteBody(original).length) ?? ''
  const originalId = /^home_chat_id:[ \t]*["']?([a-zA-Z0-9_-]+)["']?[ \t]*\r?$/mu.exec(head)?.[1]
  const legacyHomeSessionId =
    original === null ? null : (originalId ?? config.legacyHomeSessionId ?? null)
  const [bodyPath, resultsRevision] = await Promise.all([
    sessionId
      ? prepareMeetingNote(
          home,
          workspaceHome,
          sourceRoot,
          legacySource,
          legacyHomeSessionId,
          sessionId,
          isHome
        )
      : null,
    reconcileBotResults(home)
  ])
  return {
    bodyPath,
    legacyHomeSessionId,
    resultsListPath: join(workspaceHome, BOT_CHAT_RESULTS),
    resultsRevision,
    homeFolder: workspaceHome,
    ...(config.trailingBrowserTabId ? { trailingBrowserTabId: config.trailingBrowserTabId } : {})
  }
}
