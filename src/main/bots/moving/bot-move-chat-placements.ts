// Where each carried chat's files go on the new computer, for the new bot's home.
import { appendFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { claudeProjectsHostDirs } from '../../ai-vault/discovery/session-scanner-roots'
import { piSessionHistorySessionsDir } from '../../ai-vault/discovery/session-scanner-agent-sources'
import { resolveOmpSessionsDir } from '../../ai-vault/scanners/omp/omp-session-root'
import { resolveKimiSessionsDir } from '../../ai-vault/scanners/kimi/session-scanner-kimi-paths'
import { resolveGrokSessionsDir } from '#shared/agent-hook-listener/providers/grok/grok-session-paths'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { structuredAgentRuntimeMetadata } from '../../runtime/agent-session/installation/structured-agent-runtime-metadata'
import { botMoveCodexRolloutPath, codexRolloutDestination } from './bot-move-codex-chats'
import {
  type BotMoveChat,
  type BotMoveChatRoots,
  isBotMoveFolderChat,
  botMoveChatDestination,
  botMoveGrokSessionPath,
  botMoveTranscriptPath
} from './bot-move-chats'

/** Each file or folder a carried chat places here, by its package path; null when the chat can't
 *  be placed for this home (it starts fresh). */
export async function botMoveChatPlacements(
  runtime: OrcaRuntimeService,
  chat: BotMoveChat,
  home: string,
  roots: BotMoveChatRoots
): Promise<{ source: string; destination: string }[] | null> {
  if (chat.agent === 'codex') {
    const codexHome = await botMoveCodexHome(runtime)
    return codexHome && chat.codexRollouts
      ? chat.codexRollouts.map((homePath) => ({
          source: botMoveCodexRolloutPath(chat, homePath),
          destination: codexRolloutDestination(codexHome, homePath)
        }))
      : null
  }
  const destination = botMoveChatDestination(chat, home, roots)
  const source = isBotMoveFolderChat(chat.agent)
    ? botMoveGrokSessionPath(chat)
    : botMoveTranscriptPath(chat)
  return destination ? [{ source, destination }] : null
}

/** Where each agent keeps its conversations on this computer. */
export function botMoveChatRootsHere(): BotMoveChatRoots {
  return {
    claudeProjects: claudeProjectsHostDirs()[0]!,
    grokSessions: resolveGrokSessionsDir(),
    droidSessions: join(homedir(), '.factory', 'sessions'),
    piSessions: piSessionHistorySessionsDir(),
    ompSessions: resolveOmpSessionsDir(),
    kimiSessions: resolveKimiSessionsDir()
  }
}

/** Kimi finds a session's folder from its line in the session index: the carried line, its
 *  folder the new home, is appended. Undo leaves it: a line whose session folder is gone is one
 *  Kimi skips, and a later line for the same session wins. */
export async function layKimiIndexLine(
  chat: BotMoveChat,
  home: string,
  roots: BotMoveChatRoots
): Promise<void> {
  if (chat.agent !== 'kimi' || !chat.kimiIndex) {
    return
  }
  await appendFile(
    join(dirname(roots.kimiSessions), 'session_index.jsonl'),
    `${JSON.stringify({ ...chat.kimiIndex, sessionId: chat.providerSessionId, workDir: home })}\n`,
    { mode: 0o600 }
  )
}

/** The Codex home a bot's new chat resumes from here: the account home a new chat picks. */
async function botMoveCodexHome(runtime: OrcaRuntimeService): Promise<string | null> {
  const accountHome = await runtime.parts.chatHost.resolveStructuredAgentAccountHome('codex')
  const store = structuredAgentRuntimeMetadata('codex')?.transcriptImport?.conversationStore({
    accountHome,
    launchEnv: process.env
  })
  return store ? dirname(store) : null
}
