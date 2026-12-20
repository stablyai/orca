// Labels a bot's automation runs carry, and which of its home files a turn's edits wrote.

import { resolve, win32 } from 'node:path'
import { journalItemHasSideEffects } from '../../shared/agent-session/requests/tool-call-side-effects'
import {
  botMemoryFactKeys,
  botMemoryLineKey,
  type BotMemoryChange,
  type BotMemoryLine
} from '../../shared/bot-memory-lines'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../shared/agent-session/journal/agent-session-journal-types'
import type { AutomationRunEvent } from '../../shared/automation-event-triggers'
import {
  cleanBotMemoryLabel as clean,
  isOwnerMemoryMessage,
  withBotMemoryLink as withLink
} from '../../shared/bots/bot-memory-source'
import { AUTOMATION_EVENT_SOURCE_NAMES } from '../automations/automation-event-prompt'
import { comparableLocalPath } from '../filesystem/comparable-local-path'
import { companionDiffCallIdForItemId } from '../../shared/native-chat/tools/native-chat-companion-diff'
import {
  editFilesFromToolPair,
  isEditToolName
} from '../../shared/native-chat/tools/native-chat-edit-normalize'
import {
  editFilesFromPatchText,
  isNativeChatFileCountPath
} from '../../shared/native-chat/tools/native-chat-edit-patch-files'

const WINDOWS_PATH = /^[a-zA-Z]:[\\/]|^\\\\/
const DIRECT_PATH_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'str_replace'])
const HOME_NAME_PATTERN = { 'MEMORY.md': /memory\.md/i, 'SOUL.md': /soul\.md/i } as const

const homeTarget = (folder: string, filePath: string): string =>
  process.platform === 'win32' || WINDOWS_PATH.test(folder)
    ? win32.resolve(folder, filePath).toLowerCase()
    : comparableLocalPath(resolve(folder, filePath))

const matchesHomeTarget = (folder: string, filePath: string, target: string): boolean =>
  homeTarget(folder, filePath) === target

const ownField = (record: unknown, key: string): unknown =>
  typeof record === 'object' && record !== null && key in record
    ? Object.getOwnPropertyDescriptor(record, key)?.value
    : undefined

const stringField = (record: unknown, key: string): string | null => {
  const value = ownField(record, key)
  return typeof value === 'string' ? value : null
}

const containsPattern = (value: unknown, pattern: RegExp): boolean =>
  typeof value === 'string'
    ? pattern.test(value)
    : Array.isArray(value)
      ? value.some((entry) => containsPattern(entry, pattern))
      : typeof value === 'object' &&
        value !== null &&
        Object.values(value).some((entry) => containsPattern(entry, pattern))

/** Cheap path/substring gate so unrelated edits never pay LCS diffing or patch parsing. */
function mayTouchHomeFile(
  body: AgentJournalItemBody,
  folder: string,
  name: 'SOUL.md' | 'MEMORY.md',
  target: string
): boolean {
  const pattern = HOME_NAME_PATTERN[name]
  const hits = (path: string | null) => path !== null && matchesHomeTarget(folder, path, target)
  if (body.kind === 'diff') {
    return (
      (body.paths
        ? body.paths.some(hits)
        : isNativeChatFileCountPath(body.path)
          ? body.patch.truncated
          : hits(body.path)) || pattern.test(body.patch.head)
    )
  }
  if (body.kind !== 'tool-call' || body.state !== 'completed') {
    return false
  }
  const changes = ownField(body.input, 'changes')
  if (
    Array.isArray(changes) &&
    changes.some(
      (entry) =>
        hits(stringField(entry, 'path')) ||
        hits(stringField(ownField(entry, 'kind'), 'move_path') ?? stringField(entry, 'movePath'))
    )
  ) {
    return true
  }
  if (!isEditToolName(body.name)) {
    return false
  }
  if (DIRECT_PATH_TOOLS.has(body.name)) {
    return hits(stringField(body.input, 'file_path') ?? stringField(body.input, 'path'))
  }
  const diffPath = stringField(body.input, 'path') ?? stringField(body.input, 'file_path')
  return (
    (body.name === 'Diff' &&
      body.output !== undefined &&
      (pattern.test(body.output.head) ||
        (body.output.truncated &&
          !Array.isArray(ownField(body.input, 'paths')) &&
          diffPath !== null &&
          isNativeChatFileCountPath(diffPath)))) ||
    containsPattern(body.input, pattern)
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

const filePaths = (files: readonly { path: string; oldPath: string | null }[] | null) =>
  (files ?? []).flatMap((file) => (file.oldPath ? [file.path, file.oldPath] : [file.path]))

/** Files a landed edit changed; reads, commands and failed edits change none. */
function editedPaths(body: AgentJournalItemBody): string[] {
  if (body.kind === 'diff') {
    const listed = body.paths ?? [body.path]
    const parsed = body.patch.truncated
      ? null
      : editFilesFromPatchText(body.patch.head, body.path, true, body.paths)
    return [...listed, ...filePaths(parsed)]
  }
  return body.kind === 'tool-call' ? filePaths(landedEditFiles(body)) : []
}

/** An opaque command or incomplete patch cannot rule out an owner write to MEMORY.md. */
export function hasOwnerEdit(rows: readonly AgentJournalRenderItem[], folder: string): boolean {
  const target = homeTarget(folder, 'MEMORY.md')
  let owner = true
  return rows.some(({ body }) => {
    if (body.kind === 'message' && body.role === 'user') {
      owner = isOwnerMemoryMessage(body)
    }
    if (!owner || !journalItemHasSideEffects(body)) {
      return false
    }
    const paths = body.kind === 'diff' && body.patch.truncated ? [] : editedPaths(body)
    return paths.length === 0 || paths.some((path) => matchesHomeTarget(folder, path, target))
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
  return editFilesFromToolPair({
    name: body.name,
    input: body.input,
    state: body.state,
    ...(body.output ? { result: { output: body.output.head } } : {})
  })
}

/** A whole-file write lists every line it kept as added: with no before image, only a file it
 *  created when the record had no facts shows which lines it added. */
const wholeFileRewrite = (input: unknown, changeKind: string, hadFacts: boolean): boolean =>
  changeKind === 'added'
    ? hadFacts
    : stringField(input, 'old_string') === null &&
      stringField(input, 'oldString') === null &&
      (stringField(input, 'content') !== null || stringField(input, 'file_text') !== null)

/** A replacement diff with no context or deletions lacks a before image unless it created an empty file. */
const wholeFileDiffRewrite = (
  file: { changeKind: string; lines: readonly { kind: string }[] },
  hadFacts: boolean
): boolean =>
  (hadFacts || file.changeKind !== 'added') &&
  file.lines.length > 0 &&
  !file.lines.some((line) => line.kind === 'context' || line.kind === 'del')

const factKey = (text: string) => botMemoryLineKey({ line: text, after: null })

/** Preserve partial evidence when an overlapping save added lines the turn did not write. */
export function memoryFactProof(
  turn: readonly AgentJournalRenderItem[],
  folder: string,
  change: BotMemoryChange,
  before = ''
): 'wrote' | 'truncated' | 'none' | { partial: ReadonlySet<string> } {
  if (change.removed.length || !change.added.length) {
    return 'none'
  }
  const target = homeTarget(folder, 'MEMORY.md')
  const hadFacts = before !== '' && botMemoryFactKeys(before).size > 0
  // ACP emits companion diff rows before a tool call finishes; require the owning call to complete.
  const uncompletedCalls = new Map<string, 'running' | 'failed'>()
  for (const { body } of turn) {
    if (body.kind === 'tool-call' && body.callId !== undefined && body.state !== 'completed') {
      uncompletedCalls.set(body.callId, body.state)
    }
  }
  const added = new Set<string>()
  for (const item of turn) {
    const { body } = item
    if (!mayTouchHomeFile(body, folder, 'MEMORY.md', target)) {
      continue
    }
    const owner = body.kind === 'diff' ? companionDiffCallIdForItemId(item.itemId) : null
    const state = owner === null ? undefined : uncompletedCalls.get(owner)
    if (state === 'failed') {
      continue
    }
    if (
      (body.kind === 'diff' && body.patch.truncated) ||
      (body.kind === 'tool-call' &&
        body.name === 'Diff' &&
        body.output?.truncated === true &&
        stringField(body.input, 'patch') === null &&
        stringField(body.input, 'diff') === null)
    ) {
      return 'truncated'
    }
    const isDiff = body.kind === 'diff' || (body.kind === 'tool-call' && body.name === 'Diff')
    const files = landedEditFiles(body)
    if (isDiff && files === null) {
      return 'truncated'
    }
    for (const file of files ?? []) {
      if (!matchesHomeTarget(folder, file.path, target)) {
        if (file.oldPath !== null && matchesHomeTarget(folder, file.oldPath, target)) {
          return 'truncated'
        }
        continue
      }
      if (
        file.truncated ||
        file.changeKind === 'deleted' ||
        file.changeKind === 'renamed' ||
        (isDiff
          ? wholeFileDiffRewrite(file, hadFacts)
          : body.kind === 'tool-call' && wholeFileRewrite(body.input, file.changeKind, hadFacts))
      ) {
        return 'truncated'
      }
      const keysOf = (kind: 'add' | 'del') =>
        new Set(
          file.lines.flatMap((line) => (line.kind === kind ? (factKey(line.text) ?? []) : []))
        )
      const [delKeys, addKeys] = [keysOf('del'), keysOf('add')]
      const fresh = addKeys.difference(delKeys)
      if (state === 'running') {
        // A pending companion can invalidate a claim, but cannot prove one.
        if (change.added.some((line) => fresh.has(botMemoryLineKey(line) ?? ''))) {
          return 'truncated'
        }
        continue
      }
      delKeys.difference(addKeys).forEach((key) => added.delete(key))
      fresh.forEach((key) => added.add(key))
    }
  }
  const has = (line: BotMemoryLine) => added.has(botMemoryLineKey(line) ?? '')
  return change.added.every(has) ? 'wrote' : change.added.some(has) ? { partial: added } : 'none'
}

/** An overlapping turn can claim only facts its completed edits actually added to this bot's file. */
export const wroteMemoryFacts = (
  turn: readonly AgentJournalRenderItem[],
  folder: string,
  change: BotMemoryChange,
  before = ''
): boolean => memoryFactProof(turn, folder, change, before) === 'wrote'

/** Whether an edit in the bot's own turn changed this home file. */
export function writesHomeFile(
  body: AgentJournalItemBody,
  folder: string,
  name: 'SOUL.md' | 'MEMORY.md'
): boolean {
  const target = homeTarget(folder, name)
  return (
    mayTouchHomeFile(body, folder, name, target) &&
    editedPaths(body).some((path) => matchesHomeTarget(folder, path, target))
  )
}

const wholeFileContent = (body: AgentJournalItemBody): string | null =>
  body.kind === 'tool-call' &&
  DIRECT_PATH_TOOLS.has(body.name) &&
  stringField(body.input, 'old_string') === null &&
  stringField(body.input, 'oldString') === null
    ? (stringField(body.input, 'content') ?? stringField(body.input, 'file_text'))
    : null

/** Home file edit outcome for a turn: null if untouched; `{ text }` if edited (`text` null when partial). */
export function writtenHomeFileText(
  turn: readonly AgentJournalRenderItem[],
  folder: string,
  name: 'SOUL.md' | 'MEMORY.md'
): { text: string | null } | null {
  let edited = false
  let written: string | null = null
  let writtenCallId: string | null = null
  for (const item of turn) {
    const { body } = item
    if (!writesHomeFile(body, folder, name)) {
      continue
    }
    edited = true
    if (body.kind === 'diff') {
      const owner = companionDiffCallIdForItemId(item.itemId)
      if (owner !== null && owner === writtenCallId) {
        continue
      }
      written = null
      writtenCallId = null
      continue
    }
    written = wholeFileContent(body)
    writtenCallId = written !== null && body.kind === 'tool-call' ? (body.callId ?? null) : null
  }
  return edited ? { text: written } : null
}
