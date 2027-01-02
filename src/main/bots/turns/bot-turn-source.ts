// Labels a bot's automation runs carry, and which of its home files a turn's edits wrote.

import { posix, resolve, win32 } from 'node:path'
import { toolCallMayWriteFiles } from '#shared/agent-session/requests/tool-call-side-effects'
import { escapeRegex } from '#shared/text/regex-escaping'
import { botMemoryFactKeys, botMemoryLineKey, type BotMemoryChange } from '#shared/bot-memory-lines'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '#shared/agent-session/journal/agent-session-journal-types'
import type { AutomationRunEvent } from '#shared/automation-event-triggers'
import {
  cleanBotMemoryLabel as clean,
  withBotMemoryLink as withLink
} from '#shared/bots/turns/bot-memory-source'
import { AUTOMATION_EVENT_SOURCE_NAMES } from '../../automations/automation-event-prompt'
import { comparableLocalPath } from '../../filesystem/comparable-local-path'
import { companionDiffCallIdForItemId } from '#shared/native-chat/tools/native-chat-companion-diff'
import {
  editFilesFromToolPair,
  isEditToolName
} from '#shared/native-chat/tools/native-chat-edit-normalize'
import {
  editFilesFromPatchText,
  isNativeChatFileCountPath
} from '#shared/native-chat/tools/native-chat-edit-patch-files'

const WINDOWS_PATH = /^[a-zA-Z]:[\\/]|^\\\\/
const SHELL_WORD_BOUNDARY = /[\s'"`<>()=;&|]/
const SHELL_DIRECTORY_CHANGE =
  /(?<=^|[;&|\s('"`])(?:cd|chdir|pushd|popd|set-location)(?=\s|$|[;&|])/i
const SHELL_EXPANSION = /[$%~*?`]/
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

function matchesShellPath(
  text: string,
  end: number,
  base: string,
  target: string,
  changedAt: number
): boolean {
  const quote = text[end]
  const quoted = quote === '"' || quote === "'"
  const expands = (part: string): boolean =>
    SHELL_EXPANSION.test(part) || (!quoted && /[[{]/.test(part))
  const matches = (word: string, substituted = false): boolean => {
    const path = word.replace(/(^|\/)[*?]+(?=[^/*?]+$)/, '$1')
    if (matchesHomeTarget(base, path, target)) {
      return true
    }
    const moved = changedAt !== -1 && changedAt < end && !/^(?:\/|[^/]+:)/.test(path)
    if (!moved && !substituted && !expands(path)) {
      return false
    }
    // After a directory change or expansion only the literal suffix can rule out the home file.
    const parts = path.split('/')
    const expansion = parts.findLastIndex(expands)
    const suffix =
      expansion === parts.length - 1
        ? parts[expansion].split(/[}%]/).at(-1)!
        : posix.resolve('/', parts.slice(expansion + 1).join('/'))
    return WINDOWS_PATH.test(target)
      ? target.replaceAll('\\', '/').endsWith(suffix.toLowerCase())
      : target.endsWith(suffix)
  }
  let start = end
  while (start > 0 && !SHELL_WORD_BOUNDARY.test(text[start - 1])) {
    start--
  }
  // A quoted redirect names one file. Other quotes may enclose a whole command.
  if (quoted) {
    const opening = text.lastIndexOf(quote, end - 1)
    if (opening !== -1 && opening + 1 < start) {
      const span = text.slice(opening + 1, end)
      let before = opening - 1
      while (before >= 0 && /\s/.test(text[before])) {
        before--
      }
      if (text[before] === '>') {
        return matches(span)
      }
      const command =
        /[<>;&|]/.test(span) || span.split('/').some((part) => /\s/.test(part) && expands(part))
      if (command ? matchesHomeTarget(base, span, target) : matches(span)) {
        return true
      }
    }
  }
  // A closing quote or substitution can be glued to a path, e.g. "$PWD"/SOUL.md.
  const word = text.slice(start, end)
  const prefix = quoted && text[start - 1] === quote ? start - 2 : start - 1
  if (text[prefix] === '"' && prefix > 0 && word.startsWith('/')) {
    const opening = text.lastIndexOf('"', prefix - 1)
    const joined = text.slice(opening + 1, prefix)
    if (opening !== -1 && matches(joined + word)) {
      return true
    }
  }
  return matches(word, word.startsWith('/') && (text[prefix] === ')' || text[prefix] === '`'))
}

/** A possible home edit is enough to reset what a compacted transcript may still say. */
export function turnMayTouchHomeFile(
  turn: readonly AgentJournalRenderItem[],
  folder: string,
  name: 'MEMORY.md' | 'SOUL.md'
): boolean {
  const target = homeTarget(folder, name)
  return turn.some(({ body }) => {
    // A command can expose a temporary edit before exiting with an error.
    if (body.kind === 'tool-call' && body.state !== 'running') {
      const command = stringField(body.input, 'command') ?? stringField(body.input, 'cmd')
      if (command && HOME_NAME_PATTERN[name].test(command)) {
        const windows = WINDOWS_PATH.test(target)
        const text = windows ? command.replaceAll('\\', '/') : command
        const changedAt = text.search(SHELL_DIRECTORY_CHANGE)
        const cwd = stringField(body.input, 'cwd') ?? stringField(body.input, 'workdir') ?? '.'
        const base = homeTarget(folder, cwd)
        const absolute = escapeRegex(windows ? target.replaceAll('\\', '/') : target)
        // Match full paths directly (including spaces in patch headers) and resolve other spellings.
        const reference = new RegExp(
          `(?:(?:^|[\\s'"\`<>()=])${absolute}|(${escapeRegex(name)}))(?=$|[\\s'"\`<>();&|])`,
          windows ? 'gi' : 'g'
        )
        for (const match of text.matchAll(reference)) {
          if (
            !match[1] ||
            matchesShellPath(text, match.index + name.length, base, target, changedAt)
          ) {
            return toolCallMayWriteFiles('shell', { command: text })
          }
        }
        return false
      }
    }
    return mayTouchHomeFile(body, folder, name, target)
  })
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
    const listed = new Set(body.paths ?? [body.path])
    const parsed = body.patch.truncated
      ? null
      : editFilesFromPatchText(body.patch.head, body.path, true, body.paths)
    // A rename alone says nothing about which revision the bot saw.
    const changed = parsed?.filter((file) => {
      if (file.changeKind !== 'renamed' || file.added || file.removed) {
        return true
      }
      listed.delete(file.path)
      if (file.oldPath) {
        listed.delete(file.oldPath)
      }
      return false
    })
    return [...listed, ...filePaths(changed ?? null)]
  }
  return body.kind === 'tool-call' ? filePaths(landedEditFiles(body)) : []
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

type EditedFile = NonNullable<ReturnType<typeof landedEditFiles>>[number]

const isDiffTool = (body: AgentJournalItemBody) => body.kind === 'tool-call' && body.name === 'Diff'

/** The files a completed edit touched; 'truncated' when its diff was cut off or can't be read. */
function editedFiles(body: AgentJournalItemBody): EditedFile[] | 'truncated' {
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
  return landedEditFiles(body) ?? (body.kind === 'diff' || isDiffTool(body) ? 'truncated' : [])
}

/** What an edited file tells about MEMORY.md; 'truncated' when it can't show which lines were added. */
function memoryFileEdit(
  body: AgentJournalItemBody,
  file: EditedFile,
  folder: string,
  target: string,
  hadFacts: boolean
): 'elsewhere' | 'shown' | 'truncated' {
  if (!matchesHomeTarget(folder, file.path, target)) {
    const movedAway = file.oldPath !== null && matchesHomeTarget(folder, file.oldPath, target)
    return movedAway ? 'truncated' : 'elsewhere'
  }
  return file.truncated ||
    file.changeKind === 'deleted' ||
    file.changeKind === 'renamed' ||
    (body.kind === 'tool-call' && !isDiffTool(body)
      ? wholeFileRewrite(body.input, file.changeKind, hadFacts)
      : wholeFileDiffRewrite(file, hadFacts))
    ? 'truncated'
    : 'shown'
}

/** Follows one edit's facts; a line it took out and put back counts as neither. */
function noteAddedFacts(added: Set<string>, { lines }: EditedFile): void {
  const keysOf = (kind: 'add' | 'del') =>
    new Set(lines.flatMap((line) => (line.kind === kind ? (factKey(line.text) ?? []) : [])))
  const [delKeys, addKeys] = [keysOf('del'), keysOf('add')]
  delKeys.forEach((key) => !addKeys.has(key) && added.delete(key))
  addKeys.forEach((key) => !delKeys.has(key) && added.add(key))
}

/** Whether a turn's completed edits proved every added fact, had a truncated MEMORY.md diff, or neither. */
export function memoryFactProof(
  turn: readonly AgentJournalRenderItem[],
  folder: string,
  change: BotMemoryChange,
  before = ''
): 'wrote' | 'truncated' | 'none' {
  if (change.removed.length || !change.added.length) {
    return 'none'
  }
  const target = homeTarget(folder, 'MEMORY.md')
  const hadFacts = before !== '' && botMemoryFactKeys(before).size > 0
  // ACP emits companion diff rows before a tool call finishes; require the owning call to complete.
  const uncompletedCalls = new Set(
    turn.flatMap(({ body }) =>
      body.kind === 'tool-call' && body.callId !== undefined && body.state !== 'completed'
        ? [body.callId]
        : []
    )
  )
  const added = new Set<string>()
  for (const { itemId, body } of turn) {
    if (!mayTouchHomeFile(body, folder, 'MEMORY.md', target)) {
      continue
    }
    const owner = body.kind === 'diff' ? companionDiffCallIdForItemId(itemId) : null
    if (owner !== null && uncompletedCalls.has(owner)) {
      continue
    }
    const files = editedFiles(body)
    if (files === 'truncated') {
      return 'truncated'
    }
    for (const file of files) {
      const edit = memoryFileEdit(body, file, folder, target, hadFacts)
      if (edit === 'truncated') {
        return 'truncated'
      }
      if (edit === 'shown') {
        noteAddedFacts(added, file)
      }
    }
  }
  return change.added.every((line) => added.has(botMemoryLineKey(line) ?? '')) ? 'wrote' : 'none'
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
