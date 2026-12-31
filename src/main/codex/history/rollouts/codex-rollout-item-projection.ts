import { readRecord, readString } from '../../app-server/codex-item-field-readers'
import { posix, win32 } from 'node:path'
import { isWindowsAbsolutePathLike } from '../../../../shared/file-access/cross-platform-path'
import type { CodexThreadItem } from '../../structured/items/codex-thread-item-identity'
import {
  fileUriToFilesystemPath,
  filesystemPathToFileUri
} from '../../../../shared/file-links/file-uri-path'
import { codexCommandPresentation, redactCodexCommand } from './codex-command-presentation'

const ITEM_TYPES = new Map(
  [
    'UserMessage',
    'FunctionCallOutput',
    'HookPrompt',
    'AgentMessage',
    'Plan',
    'Reasoning',
    'CommandExecution',
    'DynamicToolCall',
    'CollabAgentToolCall',
    'SubAgentActivity',
    'WebSearch',
    'ImageView',
    'ImageGeneration',
    'EnteredReviewMode',
    'ExitedReviewMode',
    'FileChange',
    'McpToolCall',
    'ContextCompaction'
  ].map((type) => [type, type[0]!.toLowerCase() + type.slice(1)])
)
const EXTENSIONS = new Map<string, string>([
  ['clock.sleep', 'sleep'],
  ['web.search', 'webSearch'],
  ['image_gen.generation', 'imageGeneration']
])

function filesystemPath(value: unknown): unknown {
  if (typeof value !== 'string' || !value.startsWith('file:')) {
    return value
  }
  try {
    return fileUriToFilesystemPath(new URL(value)) ?? value
  } catch {
    return value
  }
}

function isWinDriveRelativePath(path: string): boolean {
  if (path.length < 2 || path.charCodeAt(1) !== 58) {
    return false
  }
  const drive = path.charCodeAt(0)
  if (!((drive >= 65 && drive <= 90) || (drive >= 97 && drive <= 122))) {
    return false
  }
  if (path.length === 2) {
    return true
  }
  const sep = path.charCodeAt(2)
  return sep !== 47 && sep !== 92
}

function readPath(path: string, cwd: unknown): string | null {
  if (typeof cwd !== 'string') {
    return null
  }
  try {
    const base = cwd.startsWith('file:') ? fileUriToFilesystemPath(new URL(cwd)) : cwd
    if (!base || path.includes('\0')) {
      return null
    }
    const paths = isWindowsAbsolutePathLike(base) ? win32 : posix
    if (
      paths === win32 &&
      isWinDriveRelativePath(path) &&
      path.slice(0, 2).toLowerCase() !== base.slice(0, 2).toLowerCase()
    ) {
      return null
    }
    return fileUriToFilesystemPath(new URL(filesystemPathToFileUri(paths.resolve(base, path))))
  } catch {
    return null
  }
}

function commandActions(value: unknown, cwd: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value) || value.length === 0) {
    return []
  }
  const actions: Record<string, unknown>[] = []
  for (let i = 0; i < value.length; i++) {
    const action = readRecord(value[i])
    const command = typeof action.cmd === 'string' ? redactCodexCommand(action.cmd) : ''
    if (action.type === 'read') {
      const path = typeof action.path === 'string' ? readPath(action.path, cwd) : null
      if (path !== null) {
        actions.push({ type: 'read', command, name: action.name, path })
      }
    } else if (action.type === 'search') {
      actions.push({
        type: 'search',
        command,
        query: typeof action.query === 'string' ? redactCodexCommand(action.query) : null,
        path: action.path
      })
    } else if (action.type === 'list_files') {
      actions.push({ type: 'listFiles', command, path: action.path })
    } else {
      actions.push({ type: 'unknown', command })
    }
  }
  return actions
}

/** Rust serializes Duration as secs and nanos. */
function durationMs(value: unknown): number | undefined {
  const duration = readRecord(value)
  if (
    typeof duration.secs === 'number' &&
    typeof duration.nanos === 'number' &&
    duration.secs >= 0 &&
    duration.nanos >= 0 &&
    duration.nanos < 1e9
  ) {
    const ms = duration.secs * 1000 + Math.floor(duration.nanos / 1e6)
    return Number.isSafeInteger(ms) ? ms : undefined
  }
  return undefined
}

function copyRolloutItem(
  raw: Record<string, unknown>,
  type: string,
  id: string,
  omitParsedCmd: boolean
): CodexThreadItem {
  if (!omitParsedCmd || !Object.hasOwn(raw, 'parsed_cmd')) {
    return { ...raw, type, id }
  }
  const { parsed_cmd: _omitted, ...rest } = raw
  return Object.assign(rest, { type, id })
}

function projectCommandParts(rawCommand: readonly unknown[]): string[] {
  const parts: string[] = []
  for (let i = 0; i < rawCommand.length; i++) {
    const part = rawCommand[i]
    if (typeof part === 'string') {
      parts.push(part)
    }
  }
  return parts
}

function projectFileChanges(rawValue: unknown): Record<string, unknown>[] {
  const rawChanges = readRecord(rawValue)
  const paths = Object.keys(rawChanges)
  if (paths.length > 1) {
    paths.sort()
  }
  const changes: Record<string, unknown>[] = []
  for (let i = 0; i < paths.length; i++) {
    const path = paths[i]!
    const change = readRecord(rawChanges[path])
    const diff = change.unified_diff ?? change.content ?? ''
    // Same kind shape as App Server's PatchChangeKind, whose fields stay snake_case.
    const kind =
      change.move_path == null
        ? { type: change.type }
        : { type: change.type, move_path: change.move_path }
    changes.push({
      path,
      kind,
      diff: change.move_path ? `${String(diff)}\n\nMoved to: ${String(change.move_path)}` : diff
    })
  }
  return changes
}

function projectUserMessageContent(rawContent: readonly unknown[]): unknown[] {
  const content: unknown[] = []
  for (let i = 0; i < rawContent.length; i++) {
    const value = rawContent[i]
    const part = readRecord(value)
    const partType = typeof part.type === 'string' ? part.type : String(part.type)
    if (partType === 'image' || partType === 'Image' || partType === 'input_image') {
      content.push({ ...part, type: 'image', url: part.image_url ?? part.url })
    } else if (partType === 'local_image' || partType === 'LocalImage') {
      content.push({ ...part, type: 'localImage' })
    } else {
      content.push(value)
    }
  }
  return content
}

function projectAgentMessageText(rawContent: readonly unknown[]): string {
  let text = ''
  for (let i = 0; i < rawContent.length; i++) {
    const chunk = readString(readRecord(rawContent[i]), 'text')
    if (chunk) {
      text += chunk
    }
  }
  return text
}

export function codexRolloutItem(value: unknown): CodexThreadItem | null {
  const raw = readRecord(value)
  const id = readString(raw, 'id') ?? ''
  const tag = readString(raw, 'type')
  if (!tag) {
    return null
  }
  const mappedType = ITEM_TYPES.get(tag)
  const type =
    mappedType ??
    (tag === 'command_execution'
      ? 'commandExecution'
      : tag === 'file_change'
        ? 'fileChange'
        : tag === 'Extension'
          ? (EXTENSIONS.get(String(raw.kind)) ?? 'extension')
          : tag[0]!.toLowerCase() + tag.slice(1))
  const rawCommand = raw.command
  const isCommandExecution = type === 'commandExecution' && Array.isArray(rawCommand)
  const item = copyRolloutItem(raw, type, id, isCommandExecution)
  if (raw.status === 'in_progress') {
    item.status = 'inProgress'
  }
  const firstTagCode = tag.charCodeAt(0)
  if (mappedType === undefined && firstTagCode >= 65 && firstTagCode <= 90) {
    item.persistedType = tag
  }
  if (isCommandExecution) {
    item.command = codexCommandPresentation(projectCommandParts(rawCommand))
    item.cwd = filesystemPath(raw.cwd)
    item.commandActions = commandActions(raw.parsed_cmd, raw.cwd)
    item.processId = raw.process_id
    item.source = raw.source === 'unified_exec_startup' ? 'unifiedExecStartup' : raw.source
    item.exitCode = raw.exit_code
    item.durationMs = durationMs(raw.duration)
    item.aggregatedOutput = raw.aggregated_output || undefined
  } else if (type === 'dynamicToolCall') {
    // App Server drops the core error, which only a call cancelled before its result carries.
    const error = readString(raw, 'error')
    item.contentItems = error === null ? raw.content_items : [{ type: 'inputText', text: error }]
    item.durationMs = durationMs(raw.duration)
  } else if (type === 'fileChange' && !Array.isArray(raw.changes)) {
    item.changes = projectFileChanges(raw.changes)
    item.status = item.status ?? 'inProgress'
  } else if (type === 'userMessage' && Array.isArray(raw.content)) {
    item.content = projectUserMessageContent(raw.content)
  } else if (type === 'agentMessage' && Array.isArray(raw.content) && raw.text === undefined) {
    item.text = projectAgentMessageText(raw.content)
  } else if (type === 'reasoning') {
    item.summary = raw.summary_text ?? raw.summary
    item.content = raw.raw_content ?? raw.content
  } else if (type === 'imageGeneration') {
    item.savedPath = raw.savedPath ?? raw.saved_path
  }
  return item
}
