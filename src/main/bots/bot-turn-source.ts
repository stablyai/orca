// Labels a bot's automation runs carry, and which of its home files a turn's edits wrote.

import { resolve, win32 } from 'node:path'
import {
  botMemoryFactKeys,
  botMemoryLineKey,
  type BotMemoryChange
} from '../../shared/bot-memory-lines'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../shared/agent-session/journal/agent-session-journal-types'
import type { AutomationRunEvent } from '../../shared/automation-event-triggers'
import {
  cleanBotMemoryLabel as clean,
  withBotMemoryLink as withLink
} from '../../shared/bots/bot-memory-source'
import { AUTOMATION_EVENT_SOURCE_NAMES } from '../automations/automation-event-prompt'
import { comparableLocalPath } from '../filesystem/comparable-local-path'
import { companionDiffCallIdForItemId } from '../../shared/native-chat/tools/native-chat-companion-diff'
import { editFilesFromToolPair } from '../../shared/native-chat/tools/native-chat-edit-normalize'
import { editFilesFromPatchText } from '../../shared/native-chat/tools/native-chat-edit-patch-files'

const WINDOWS_PATH = /^[a-zA-Z]:[\\/]|^\\\\/

function sameHomeFile(folder: string, filePath: string, name: 'SOUL.md' | 'MEMORY.md'): boolean {
  if (process.platform === 'win32' || WINDOWS_PATH.test(folder)) {
    return (
      win32.resolve(folder, filePath).toLowerCase() === win32.resolve(folder, name).toLowerCase()
    )
  }
  return (
    comparableLocalPath(resolve(folder, filePath)) === comparableLocalPath(resolve(folder, name))
  )
}

/** An automation run's label, as its message carries it: the event that started it, else itself. */
export function automationRunMemoryLabel(
  automationName: string,
  event?: Pick<AutomationRunEvent, 'source' | 'place' | 'actor' | 'url'>
): string {
  if (!event) {
    return clean(`Automation ${automationName}`)
  }
  const where = `${AUTOMATION_EVENT_SOURCE_NAMES[event.source]}${event.place ? ` ${event.place}` : ''}`
  return withLink(clean(event.actor ? `${where}, ${event.actor}` : where), event.url)
}

/** Files a landed edit changed; reads, commands and failed edits change none. */
function editedPaths(body: AgentJournalItemBody): string[] {
  if (body.kind === 'diff') {
    return body.paths ?? [body.path]
  }
  if (body.kind !== 'tool-call') {
    return []
  }
  const files = landedToolFiles(body)
  return (files ?? []).flatMap((file) => (file.oldPath ? [file.path, file.oldPath] : [file.path]))
}

function landedToolFiles(body: Extract<AgentJournalItemBody, { kind: 'tool-call' }>) {
  return editFilesFromToolPair({
    name: body.name,
    input: body.input,
    state: body.state,
    ...(body.output ? { result: { output: body.output.head } } : {})
  })
}

function landedEditFiles(body: AgentJournalItemBody) {
  if (body.kind === 'diff') {
    return body.patch.truncated
      ? null
      : editFilesFromPatchText(body.patch.head, body.path, false, body.paths)
  }
  if (body.kind !== 'tool-call' || body.state !== 'completed') {
    return null
  }
  return landedToolFiles(body)
}

function hasStringField(record: object, key: string): boolean {
  return key in record && typeof Object.getOwnPropertyDescriptor(record, key)?.value === 'string'
}

/** A whole-file write lists every line it kept as added: with no before image, only a file it
 *  created when the record had no facts shows which lines it added. */
function wholeFileRewrite(input: unknown, changeKind: string, hadFacts: boolean): boolean {
  if (changeKind === 'added') {
    return hadFacts
  }
  if (typeof input !== 'object' || input === null) {
    return false
  }
  return (
    !hasStringField(input, 'old_string') &&
    !hasStringField(input, 'oldString') &&
    (hasStringField(input, 'content') || hasStringField(input, 'file_text'))
  )
}

/** A replacement diff with no context or deletions lacks a before image unless it created an empty file. */
function wholeFileDiffRewrite(
  file: {
    changeKind: string
    lines: readonly { kind: string }[]
  },
  hadFacts: boolean
): boolean {
  return (
    (hadFacts || file.changeKind !== 'added') &&
    file.lines.length > 0 &&
    !file.lines.some((line) => line.kind === 'context' || line.kind === 'del')
  )
}

/** An overlapping turn can claim only facts its completed edits actually added to this bot's file. */
export function wroteMemoryFacts(
  turn: readonly AgentJournalRenderItem[],
  folder: string,
  change: BotMemoryChange,
  before = ''
): boolean {
  if (change.removed.length || !change.added.length) {
    return false
  }
  const hadFacts = before !== '' && botMemoryFactKeys(before).size > 0
  // ACP emits companion diff rows before a tool call finishes; require the owning call to complete.
  const uncompletedCalls = new Set<string>()
  for (const { body } of turn) {
    if (body.kind === 'tool-call' && body.callId !== undefined && body.state !== 'completed') {
      uncompletedCalls.add(body.callId)
    }
  }
  const added = new Set<string>()
  for (const item of turn) {
    const { body } = item
    if (body.kind === 'diff') {
      const owner = companionDiffCallIdForItemId(item.itemId)
      if (owner !== null && uncompletedCalls.has(owner)) {
        continue
      }
    }
    const isDiff = body.kind === 'diff' || (body.kind === 'tool-call' && body.name === 'Diff')
    for (const file of landedEditFiles(body) ?? []) {
      if (
        file.truncated ||
        !sameHomeFile(folder, file.path, 'MEMORY.md') ||
        (isDiff
          ? wholeFileDiffRewrite(file, hadFacts)
          : body.kind === 'tool-call' && wholeFileRewrite(body.input, file.changeKind, hadFacts))
      ) {
        continue
      }
      for (const line of file.lines) {
        if (line.kind === 'add') {
          const key = botMemoryLineKey({ line: line.text, after: null })
          if (key !== null) {
            added.add(key)
          }
        }
      }
    }
  }
  return change.added.every((line) => added.has(botMemoryLineKey(line) ?? ''))
}

/** Whether an edit in the bot's own turn changed this home file. */
export function writesHomeFile(
  body: AgentJournalItemBody,
  folder: string,
  name: 'SOUL.md' | 'MEMORY.md'
): boolean {
  return editedPaths(body).some((path) => sameHomeFile(folder, path, name))
}
