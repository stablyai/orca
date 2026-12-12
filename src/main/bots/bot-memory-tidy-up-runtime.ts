// The runtime's one Tidy-up runner, ticked with Look around's on the automation scheduler.
import { open, readdir, readFile } from 'node:fs/promises'
import { isBotBackgroundRun } from './bot-background-run-records'
import { join } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import type { Bot } from '../../shared/bot-types'
import { botOfHomeWorkspace } from '../../shared/bots/bot-homes'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import {
  conversationRecordReader,
  readAgentSessionRecordStore
} from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { botTurns, runtimeBotAutomationSessions } from './bot-automation-sessions'
import { systemBackgroundRunPower } from './bot-background-run-power'
import { requireStructuredHost } from './bot-chat-session'
import { botChatReads } from './bot-chat-reads'
import { withoutExpiredAttachmentReferencesInText } from './bot-chat-attachment-references'
import { agentSessionAttachmentStoreRoot } from '../native-chat/agent-session-attachments/agent-session-attachment-references'
import { tidyUpNoteBody } from '../../shared/bots/bot-tidy-up'
import { writeInChat } from './bot-chat-status-line'
import { tidyUpOffNoteBody } from '../../shared/bots/bot-look-around-off-note'
import { botRunFailure } from './bot-run-failure-code'
import { botHomeFolder, localBotHomeFilesystem } from './bot-home'
import { LOOK_FAILURES_TO_TURN_OFF } from './bot-look-around-failures'
import {
  chatsSpokenInSince,
  ownerChatLines,
  TIDY_UP_ARCHIVE,
  TIDY_UP_CHATS,
  TIDY_UP_MEMORY_FILES,
  type TidyUpChat,
  type TidyUpMemoryFile
} from './bot-memory-tidy-up'
import { hostSalvageStore } from './bot-memory-salvage-store'
import { hostOwnerNames } from './bot-owner-names'
import { BotTidyUpRunner } from './bot-memory-tidy-up-runner'
import { watchBotTurnEnds } from './bot-run-turn-watch'

const runners = new WeakMap<object, BotTidyUpRunner>()

function botSessions(bot: Bot, reader = readAgentSessionRecordStore()) {
  if (!reader) {
    return []
  }
  const home = folderWorkspaceKey(bot.folderWorkspaceId)
  return (reader.listRecordsInWorkspace?.(home) ?? reader.listRecords()).filter(
    (record) => botOfHomeWorkspace([bot], record.location.workspaceId) !== null
  )
}

/** A file's text, or just enough of its start or end to hold `chars` of its trimmed text. */
async function readMemoryFile(path: string, chars: number, from: 'start' | 'end'): Promise<string> {
  const handle = await open(path, 'r')
  try {
    const { size } = await handle.stat()
    // A UTF-16 unit is at most 3 UTF-8 bytes, and the cut may split one character.
    const length = Math.min(size, chars * 3 + 3)
    const { buffer, bytesRead } = await handle.read(
      Buffer.alloc(length),
      0,
      length,
      from === 'start' ? 0 : size - length
    )
    if (length === size) {
      return buffer.toString('utf8', 0, bytesRead)
    }
    let skip = 0
    while (from === 'end' && skip < 3 && (buffer[skip] & 0xc0) === 0x80) {
      skip++
    }
    const text =
      from === 'start'
        ? new StringDecoder('utf8').write(buffer.subarray(0, bytesRead))
        : buffer.toString('utf8', skip, bytesRead)
    // Mostly whitespace near the cut: the window is short, so read it all.
    return text.trim().length >= chars ? text : await readFile(path, 'utf8')
  } finally {
    await handle.close()
  }
}

/** The memory files as far as the prompt reads them: topics in name order until their budget is
 *  used, and the archive's end. */
async function memoryFiles(folder: string): Promise<TidyUpMemoryFile[]> {
  const names = await readdir(join(folder, 'memory')).catch(() => [])
  const files: TidyUpMemoryFile[] = []
  let topicChars = 0
  for (const file of names.filter((name) => name.endsWith('.md')).toSorted()) {
    const name = file.slice(0, -'.md'.length)
    const archive = name === TIDY_UP_ARCHIVE
    if (!archive && topicChars >= TIDY_UP_MEMORY_FILES.topics) {
      continue
    }
    const text = await readMemoryFile(
      join(folder, 'memory', file),
      archive ? TIDY_UP_MEMORY_FILES.archive : TIDY_UP_MEMORY_FILES.topic,
      archive ? 'end' : 'start'
    ).catch(() => '')
    if (text.trim() === '') {
      continue
    }
    files.push({ name, text })
    if (!archive) {
      topicChars += Math.min(text.trim().length, TIDY_UP_MEMORY_FILES.topic)
    }
  }
  return files
}

export function runtimeTidyUpRunner(runtime: OrcaRuntimeService): BotTidyUpRunner {
  const existing = runners.get(runtime)
  if (existing) {
    return existing
  }
  const store = runtime.lookAround
  const runner = new BotTidyUpRunner({
    bots: () => (runtime.bots.enabled() ? runtime.bots.list() : []),
    unsettled: runtime.unsettledBotSessions,
    store,
    newChats: async (bot, since, until, sessionIds) => {
      const host = await requireStructuredHost(runtime)
      const recordStore = conversationRecordReader(host.deps.store)
      if (sessionIds?.some((id) => recordStore.isSessionUnreadable?.(id))) {
        throw new Error('Cannot read a pending tidy-up session')
      }
      const reads = botChatReads(runtime)
      const chats: (TidyUpChat & { sessionId: string })[] = []
      const records = botSessions(bot, recordStore)
      const bySession = new Map(records.map((record) => [record.sessionId, record]))
      const selected = sessionIds
        ? sessionIds.flatMap((id) => bySession.get(id) ?? [])
        : chatsSpokenInSince(records, since)
      for (const record of selected) {
        if (chats.length === TIDY_UP_CHATS.max) {
          break
        }
        const { sessionId } = record
        if (isBotBackgroundRun(store, record)) {
          continue
        }
        const lines = ownerChatLines(await reads.messagesSince(sessionId, since), since, until)
        if (lines.some(({ by }) => by === 'owner')) {
          chats.push({ sessionId, title: record.conversationName ?? null, lines })
        }
      }
      return chats
    },
    stripExpiredAttachments: async (text) => {
      const host = await requireStructuredHost(runtime)
      return withoutExpiredAttachmentReferencesInText(
        agentSessionAttachmentStoreRoot(host.deps.journalDatabase.stateDirectory),
        text
      )
    },
    busy: (bot) => botSessions(bot).some(({ sessionId }) => botTurns.running(sessionId)),
    memory: runtime.bots.memory,
    fs: localBotHomeFilesystem,
    salvage: hostSalvageStore(),
    ownerNames: hostOwnerNames,
    memoryFiles,
    homeFolder: (bot) => botHomeFolder(bot),
    // Never installs the chat host again once the host is shutting down.
    sessions: runtimeBotAutomationSessions(runtime, { refuseDuringShutdown: true }),
    stopTurn: botTurns.stop,
    turnRunning: botTurns.running,
    watchTurns: async () => watchBotTurnEnds(await requireStructuredHost(runtime)),
    noteTidied: (bot, note) =>
      writeInChat(bot.chatSessionId ?? undefined, tidyUpNoteBody(note), 'tidy-up'),
    turnOff: async (bot, lastError) => {
      await runtime.bots.update(bot.id, { tidyUp: { on: false } })
      writeInChat(
        bot.chatSessionId ?? undefined,
        tidyUpOffNoteBody({
          botId: bot.id,
          count: LOOK_FAILURES_TO_TURN_OFF,
          error: lastError,
          failure: botRunFailure(lastError)
        }),
        'tidy-up'
      )
    },
    power: systemBackgroundRunPower(),
    changed: (botId) => runtime.notifyBotsChanged({ botIds: [botId], kinds: ['lookAround'] }),
    now: Date.now
  })
  runners.set(runtime, runner)
  return runner
}
