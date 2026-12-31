// A moved bot's chats, Claude's, Droid's, Grok's and Codex's for now: each conversation found from
// Orca's own records, carried, and re-homed on the new computer. Claude and Droid file a transcript
// under their working folder and record that folder in its lines; Grok files a session folder under
// it and records the folder in its summary. Only that one path is rewritten; anything else naming
// the old home stays as history. Codex's rollouts move unchanged (`bot-move-codex-chats.ts`).
// Placing and taking back is `bot-move-chat-publish.ts`. Native chat then adopts the re-homed
// conversation, which rebuilds Orca's view of it.
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, open, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { Transform } from 'node:stream'
import { StringDecoder } from 'node:string_decoder'
import { pipeline } from 'node:stream/promises'
import * as z from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { encodeClaudeProjectPath } from '../../ai-vault/scanners/claude/claude-project-dir-encoding'
import { grokEncodedCwdDirName } from '#shared/agent-hook-listener/providers/grok/grok-session-paths'
import { copyPath } from '#shared/copy-path'
import { kimiWorkspaceFolder } from '../../kimi/kimi-transcript-import'

// Claude cuts longer bucket names to `<first 200>-<hash>`; such a home's chats aren't carried yet.
const CLAUDE_BUCKET_NAME_MAX_LENGTH = 200

/** A Codex rollout's path in Codex's home, as a package names it. */
export const CODEX_ROLLOUT_HOME_PATH =
  /^(?:sessions|archived_sessions)\/\d{4}\/\d{2}\/\d{2}\/rollout-[A-Za-z0-9_.-]{1,200}\.jsonl(?:\.zst)?$/

/** Agents whose chats a move carries; another agent's start fresh on the new computer. */
export const BOT_MOVE_CHAT_AGENTS = [
  'claude',
  'grok',
  'codex',
  'droid',
  'pi',
  'omp',
  'kimi'
] as const
export type BotMoveChatAgent = (typeof BOT_MOVE_CHAT_AGENTS)[number]

/** Agents whose conversation is a folder (a session folder); the others' is one file. */
export function isBotMoveFolderChat(agent: BotMoveChatAgent): boolean {
  return agent === 'grok' || agent === 'kimi'
}

export function isBotMoveChatAgent(agent: string): agent is BotMoveChatAgent {
  return BOT_MOVE_CHAT_AGENTS.some((entry) => entry === agent)
}

export const BotMoveChatSchema = lazyZodSchema(() =>
  z.object({
    /** The chat's id on the old computer, which item rows name. */
    sessionId: z.string().regex(/^[A-Za-z0-9_.:-]{1,200}$/),
    /** The agent's own conversation id (Claude's and Droid's transcript file name). */
    providerSessionId: z.string().regex(/^[A-Za-z0-9_-]{1,200}$/),
    home: z.boolean(),
    /** The name its owner gave it. */
    name: z.string().max(1000).optional(),
    /** A chat with no tab: closed, or working in the background. Absent: in a tab, or a package from
     *  before this was carried. */
    place: z.enum(['background', 'closed']).optional(),
    /** Absent in a package from the first builds, which carried Claude's only. */
    agent: z.enum(BOT_MOVE_CHAT_AGENTS).default('claude'),
    /** Codex: each rollout the chat reads, its own first, by its path in Codex's home. */
    codexRollouts: z.array(z.string().regex(CODEX_ROLLOUT_HOME_PATH)).min(1).max(1000).optional(),
    /** Pi and omp: the transcript's file name, which starts with its time. */
    fileName: z
      .string()
      .regex(/^[A-Za-z0-9_.:+-]{1,250}\.jsonl$/)
      .optional(),
    /** Kimi: the session's line in Kimi's session index, laid in again for the new home. */
    kimiIndex: z.record(z.string(), z.unknown()).optional()
  })
)
export type BotMoveChat = z.infer<typeof BotMoveChatSchema>

export const BotMoveChatsSchema = lazyZodSchema(() =>
  z.object({
    /** The old home's absolute path: the one path re-homing rewrites. */
    oldHome: z.string().min(1).max(4096),
    chats: z.array(BotMoveChatSchema).max(10_000)
  })
)
export type BotMoveChats = z.infer<typeof BotMoveChatsSchema>

/** A Claude, Droid, pi or omp chat's transcript in the package. */
export function botMoveTranscriptPath(chat: Pick<BotMoveChat, 'sessionId'>): string {
  return `chat/${chat.sessionId}/transcript.jsonl`
}

/** A Grok or Kimi chat's session folder in the package. */
export function botMoveGrokSessionPath(chat: Pick<BotMoveChat, 'sessionId'>): string {
  return `chat/${chat.sessionId}/session`
}

export type BotMoveChatRoots = {
  claudeProjects: string
  grokSessions: string
  droidSessions: string
  piSessions: string
  ompSessions: string
  kimiSessions: string
}

/** Where the conversation goes for the new home: a transcript file (Claude, Droid, pi, omp) or a
 *  session folder (Grok, Kimi). Null when the home's name is too long for the agent's folder names. */
export function botMoveChatDestination(
  chat: Pick<BotMoveChat, 'agent' | 'providerSessionId' | 'fileName'>,
  home: string,
  roots: BotMoveChatRoots
): string | null {
  if (chat.agent === 'pi' || chat.agent === 'omp') {
    // Pi's folder per working folder, which omp still reads: `--<path, separators as dashes>--`.
    const bucket = `--${home.replace(/^[\\/]/, '').replace(/[\\/:]/g, '-')}--`
    const root = chat.agent === 'pi' ? roots.piSessions : roots.ompSessions
    return Buffer.byteLength(bucket) > 255 || !root
      ? null
      : join(root, bucket, chat.fileName ?? `${chat.providerSessionId}.jsonl`)
  }
  if (chat.agent === 'kimi') {
    return join(roots.kimiSessions, kimiWorkspaceFolder(home), chat.providerSessionId)
  }
  if (chat.agent === 'claude') {
    return claudeTranscriptFileFor(roots.claudeProjects, home, chat.providerSessionId)
  }
  if (chat.agent === 'droid') {
    // Droid's folder per working folder: every separator a dash (`DROID_TRANSCRIPT_IMPORT`).
    const bucket = home.replace(/[\\/:]/g, '-')
    return Buffer.byteLength(bucket) > 255
      ? null
      : join(roots.droidSessions, bucket, `${chat.providerSessionId}.jsonl`)
  }
  const bucket = grokEncodedCwdDirName(home)
  return bucket ? join(roots.grokSessions, bucket, chat.providerSessionId) : null
}

/** Copies a Grok or Kimi session folder to `destination`, its recorded folder rewritten from
 *  `oldHome` to `newHome` (Grok's summary, Kimi's state). Refuses to overwrite a session. */
export async function rehomeGrokSession(input: {
  agent?: 'grok' | 'kimi'
  sourceFolder: string
  destination: string
  oldHome: string
  newHome: string
  /** Already made, empty, by the caller (`reserveBotMoveChat`): filled, never removed here. */
  reserved?: true
}): Promise<void> {
  if (!input.reserved) {
    await reserveBotMoveChat(input.agent ?? 'grok', input.destination)
  }
  try {
    // Into the folder made for it, entry by entry: fs.cp refuses an existing destination folder.
    for (const name of await readdir(input.sourceFolder)) {
      await copyPath(join(input.sourceFolder, name), join(input.destination, name), {
        recursive: true,
        errorOnExist: true,
        force: false
      })
    }
    if (input.agent === 'kimi') {
      await rehomeKimiState(join(input.destination, 'state.json'), input.oldHome, input.newHome)
      return
    }
    const summaryPath = join(input.destination, 'summary.json')
    const text = await readFile(summaryPath, 'utf8').catch(() => null)
    if (text !== null) {
      const summary: unknown = JSON.parse(text)
      if (summary && typeof summary === 'object' && 'info' in summary) {
        const info = summary.info
        if (info && typeof info === 'object' && 'cwd' in info && info.cwd === input.oldHome) {
          await writeFile(
            summaryPath,
            JSON.stringify({ ...summary, info: { ...info, cwd: input.newHome } })
          )
        }
      }
    }
  } catch (error) {
    // Ours either way: made by this call or reserved by the caller, never someone else's.
    await rm(input.destination, { recursive: true, force: true })
    throw error
  }
}

/** Makes the conversation's destination, empty, failing when anything is already there: only what
 *  this makes is ever the move's to take back. */
export async function reserveBotMoveChat(
  agent: BotMoveChatAgent,
  destination: string
): Promise<void> {
  await mkdir(dirname(destination), { recursive: true })
  try {
    await (isBotMoveFolderChat(agent)
      ? mkdir(destination)
      : open(destination, 'wx', 0o600).then((handle) => handle.close()))
  } catch (error) {
    throw isExists(error) ? new Error('bot-move-transcript-exists') : error
  }
}

/** Kimi's state names its working folder among its top-level values: that one is rewritten. */
async function rehomeKimiState(path: string, oldHome: string, newHome: string): Promise<void> {
  const text = await readFile(path, 'utf8').catch(() => null)
  const state: unknown = text === null ? null : JSON.parse(text)
  if (!state || typeof state !== 'object' || Array.isArray(state)) {
    return
  }
  const entries = Object.entries(state)
  if (entries.some(([, value]) => value === oldHome)) {
    await writeFile(
      path,
      JSON.stringify(
        Object.fromEntries(
          entries.map(([key, value]) => [key, value === oldHome ? newHome : value])
        )
      )
    )
  }
}

/** Where Claude looks for a conversation run in `home`: `<projects>/<encoded home>/<id>.jsonl`. */
export function claudeTranscriptFileFor(
  projectsDir: string,
  home: string,
  providerSessionId: string
): string | null {
  const bucket = encodeClaudeProjectPath(home)
  return bucket.length > CLAUDE_BUCKET_NAME_MAX_LENGTH
    ? null
    : join(projectsDir, bucket, `${providerSessionId}.jsonl`)
}

/** Copies a transcript line by line (Claude's or Droid's), rewriting each line's recorded working
 *  folder from `oldHome` to `newHome`. A line that isn't JSON is kept as it is. Refuses to overwrite a transcript. */
export async function rehomeClaudeTranscript(input: {
  sourcePath: string
  destinationPath: string
  oldHome: string
  newHome: string
  /** Already made, empty, by the caller (`reserveBotMoveChat`): written into, never removed here. */
  reserved?: true
}): Promise<void> {
  if (!input.reserved) {
    await reserveBotMoveChat('claude', input.destinationPath)
  }
  let rest = ''
  // A character split across two reads is joined, not turned into two replacement marks.
  const decoder = new StringDecoder('utf8')
  const rehome = (line: string) => rehomeLine(line, input.oldHome, input.newHome)
  const lines = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      const parts = (rest + decoder.write(chunk)).split('\n')
      rest = parts.pop() ?? ''
      callback(null, parts.map((line) => `${rehome(line)}\n`).join(''))
    },
    flush(callback) {
      const last = rest + decoder.end()
      callback(null, last ? `${rehome(last)}\n` : '')
    }
  })
  try {
    // One pipeline: a read, write or full-disk error rejects here instead of escaping as an event.
    await pipeline(
      createReadStream(input.sourcePath),
      lines,
      createWriteStream(input.destinationPath, { flags: 'w', mode: 0o600 })
    )
  } catch (error) {
    // Ours either way: made by this call or reserved by the caller, never someone else's.
    await rm(input.destinationPath, { force: true })
    throw error
  }
}

function rehomeLine(line: string, oldHome: string, newHome: string): string {
  if (!line.includes(JSON.stringify(oldHome).slice(1, -1))) {
    return line
  }
  try {
    const value: unknown = JSON.parse(line)
    if (value && typeof value === 'object' && 'cwd' in value && value.cwd === oldHome) {
      return JSON.stringify({ ...value, cwd: newHome })
    }
  } catch {
    // Not a JSON line: history as it was.
  }
  return line
}

export function isExists(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'EEXIST'
}
