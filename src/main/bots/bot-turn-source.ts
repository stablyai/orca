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

const homeTarget = (folder: string, name: 'SOUL.md' | 'MEMORY.md'): string =>
  process.platform === 'win32' || WINDOWS_PATH.test(folder)
    ? win32.resolve(folder, name).toLowerCase()
    : comparableLocalPath(resolve(folder, name))

const matchesHomeTarget = (folder: string, filePath: string, target: string): boolean =>
  (process.platform === 'win32' || WINDOWS_PATH.test(folder)
    ? win32.resolve(folder, filePath).toLowerCase()
    : comparableLocalPath(resolve(folder, filePath))) === target

const ownField = (record: object, key: string): unknown =>
  key in record ? Object.getOwnPropertyDescriptor(record, key)?.value : undefined

const stringField = (record: object, key: string): string | null => {
  const value = ownField(record, key)
  return typeof value === 'string' ? value : null
}

function containsPattern(value: unknown, pattern: RegExp): boolean {
  if (typeof value === 'string') {
    return pattern.test(value)
  }
  if (Array.isArray(value)) {
    return value.some((entry) => containsPattern(entry, pattern))
  }
  return (
    typeof value === 'object' &&
    value !== null &&
    Object.values(value).some((entry) => containsPattern(entry, pattern))
  )
}

/** Cheap path/substring gate so unrelated edits never pay LCS diffing or patch parsing. */
function mayTouchHomeFile(
  body: AgentJournalItemBody,
  folder: string,
  name: 'SOUL.md' | 'MEMORY.md',
  target: string
): boolean {
  const pattern = HOME_NAME_PATTERN[name]
  if (body.kind === 'diff') {
    return (
      (body.paths
        ? body.paths.some((path) => matchesHomeTarget(folder, path, target))
        : !isNativeChatFileCountPath(body.path) && matchesHomeTarget(folder, body.path, target)) ||
      pattern.test(body.patch.head)
    )
  }
  if (body.kind !== 'tool-call' || body.state !== 'completed') {
    return false
  }
  const input = typeof body.input === 'object' && body.input !== null ? body.input : null
  const changes = input ? ownField(input, 'changes') : undefined
  if (
    Array.isArray(changes) &&
    changes.some((entry) => {
      if (typeof entry !== 'object' || entry === null) {
        return false
      }
      const kind = ownField(entry, 'kind')
      const move =
        (typeof kind === 'object' && kind !== null ? stringField(kind, 'move_path') : null) ??
        stringField(entry, 'movePath')
      return [stringField(entry, 'path'), move].some(
        (filePath) => filePath !== null && matchesHomeTarget(folder, filePath, target)
      )
    })
  ) {
    return true
  }
  if (!isEditToolName(body.name)) {
    return false
  }
  if (input && DIRECT_PATH_TOOLS.has(body.name)) {
    const path = stringField(input, 'file_path') ?? stringField(input, 'path')
    return path !== null && matchesHomeTarget(folder, path, target)
  }
  return (
    (body.name === 'Diff' && body.output !== undefined && pattern.test(body.output.head)) ||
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
  return body.kind === 'tool-call' ? filePaths(landedToolFiles(body)) : []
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
    stringField(input, 'old_string') === null &&
    stringField(input, 'oldString') === null &&
    (stringField(input, 'content') !== null || stringField(input, 'file_text') !== null)
  )
}

/** A replacement diff with no context or deletions lacks a before image unless it created an empty file. */
function wholeFileDiffRewrite(
  file: { changeKind: string; lines: readonly { kind: string }[] },
  hadFacts: boolean
): boolean {
  return (
    (hadFacts || file.changeKind !== 'added') &&
    file.lines.length > 0 &&
    !file.lines.some((line) => line.kind === 'context' || line.kind === 'del')
  )
}

const factKey = (text: string) => botMemoryLineKey({ line: text, after: null })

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
  const target = homeTarget(folder, 'MEMORY.md')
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
    if (!mayTouchHomeFile(body, folder, 'MEMORY.md', target)) {
      continue
    }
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
        !matchesHomeTarget(folder, file.path, target) ||
        (isDiff
          ? wholeFileDiffRewrite(file, hadFacts)
          : body.kind === 'tool-call' && wholeFileRewrite(body.input, file.changeKind, hadFacts))
      ) {
        continue
      }
      // Exclude facts both deleted and re-added in the same edit (e.g. a replacement patch retaining X).
      const deleted = new Set(
        file.lines.flatMap((line) => (line.kind === 'del' ? [factKey(line.text)] : []))
      )
      for (const line of file.lines) {
        const key = line.kind === 'add' ? factKey(line.text) : null
        if (key !== null && !deleted.has(key)) {
          added.add(key)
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
  const target = homeTarget(folder, name)
  return (
    mayTouchHomeFile(body, folder, name, target) &&
    editedPaths(body).some((path) => matchesHomeTarget(folder, path, target))
  )
}
