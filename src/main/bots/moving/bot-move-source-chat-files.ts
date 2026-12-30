// Where a chat's conversation is on the old computer, per agent, from the handle Orca recorded for
// it: never from a path a client sends. Pi's handle names its transcript; the others an id.
import { createReadStream } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import * as z from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { DROID_TRANSCRIPT_IMPORT } from '../../droid/droid-transcript-import'
import { KIMI_TRANSCRIPT_IMPORT } from '../../kimi/kimi-transcript-import'
import { piSessionHistorySessionsDir } from '../../ai-vault/discovery/session-scanner-agent-sources'
import { sessionIdFromFileName } from '../../ai-vault/parsing/session-scanner-accumulator'
import {
  kimiSessionDirFromWirePath,
  resolveKimiSessionsDir
} from '../../ai-vault/scanners/kimi/session-scanner-kimi-paths'
import { admitTranscriptPath } from '../../native-chat/transcript-discovery/transcript-path-admission'
import { resolveSessionFilePath } from '../../native-chat/session-file-resolver'
import type { BotMoveChatAgent } from './bot-move-chats'

const PROVIDER_ID = /^[A-Za-z0-9_-]{1,200}$/

export type BotMoveChatFile = {
  /** The transcript, or a file in the session folder (Grok, Kimi). */
  path: string
  providerSessionId: string
  fileName?: string
  kimiIndex?: Record<string, unknown>
}

const PiHeader = lazyZodSchema(() => z.object({ type: z.literal('session'), id: z.string() }))

/** From the session's first line, or its file name when an older Pi left the id out. */
async function piSessionId(path: string): Promise<string> {
  const input = createReadStream(path)
  const lines = createInterface({ input, crlfDelay: Infinity })
  try {
    for await (const line of lines) {
      return PiHeader.parse(JSON.parse(line)).id
    }
  } catch {
    // Named by its file.
  } finally {
    lines.close()
    input.destroy()
  }
  return sessionIdFromFileName(path)
}

export async function findBotMoveChatFile(
  agent: BotMoveChatAgent,
  nativeId: string,
  home: string
): Promise<BotMoveChatFile | null> {
  if (agent === 'pi') {
    const path = (await admitTranscriptPath(piSessionHistorySessionsDir(), nativeId))?.path
    const providerSessionId = path ? await piSessionId(path) : ''
    return path && PROVIDER_ID.test(providerSessionId)
      ? { path, providerSessionId, fileName: basename(path) }
      : null
  }
  if (!PROVIDER_ID.test(nativeId)) {
    return null
  }
  if (agent === 'kimi') {
    const store = resolveKimiSessionsDir()
    const wire = await KIMI_TRANSCRIPT_IMPORT.findTranscript({
      providerSessionId: nativeId,
      store,
      launchEnv: process.env,
      workspaceCwd: home
    })
    const kimiIndex = wire
      ? await kimiIndexLine(join(dirname(store), 'session_index.jsonl'), nativeId)
      : null
    return wire && kimiIndex
      ? {
          path: join(kimiSessionDirFromWirePath(wire), 'state.json'),
          providerSessionId: nativeId,
          kimiIndex
        }
      : null
  }
  const path = await (agent === 'droid'
    ? DROID_TRANSCRIPT_IMPORT.findTranscript({
        providerSessionId: nativeId,
        store: join(homedir(), '.factory', 'sessions'),
        launchEnv: process.env,
        workspaceCwd: home
      })
    : resolveSessionFilePath(agent, nativeId, { cwd: home }))
  return path
    ? {
        path,
        providerSessionId: nativeId,
        ...(agent === 'omp' ? { fileName: basename(path) } : {})
      }
    : null
}

/** The session's last line in Kimi's index (a later line wins, as Kimi reads it). */
async function kimiIndexLine(
  indexPath: string,
  sessionId: string
): Promise<Record<string, unknown> | null> {
  // shortcut: reads the whole index; fine for one home's sessions, stream it if indexes grow large.
  const text = await readFile(indexPath, 'utf8').catch(() => '')
  let found: Record<string, unknown> | null = null
  for (const line of text.split('\n')) {
    try {
      const value: unknown = JSON.parse(line)
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: checked to be a plain object above; its fields stay unknown.
        const record = value as Record<string, unknown>
        if (record.sessionId === sessionId) {
          found = record
        }
      }
    } catch {
      // Not a line Kimi reads either.
    }
  }
  return found
}
