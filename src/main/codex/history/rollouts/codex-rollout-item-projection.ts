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
      /^[A-Za-z]:(?![\\/])/.test(path) &&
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
  return (Array.isArray(value) ? value : []).flatMap((raw) => {
    const action = readRecord(raw)
    const command = typeof action.cmd === 'string' ? redactCodexCommand(action.cmd) : ''
    if (action.type === 'read') {
      const path = typeof action.path === 'string' ? readPath(action.path, cwd) : null
      return path === null ? [] : [{ type: 'read', command, name: action.name, path }]
    }
    if (action.type === 'search') {
      return [
        {
          type: 'search',
          command,
          query: typeof action.query === 'string' ? redactCodexCommand(action.query) : null,
          path: action.path
        }
      ]
    }
    if (action.type === 'list_files') {
      return [{ type: 'listFiles', command, path: action.path }]
    }
    return [{ type: 'unknown', command }]
  })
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

export function codexRolloutItem(value: unknown): CodexThreadItem | null {
  const raw = readRecord(value)
  const id = readString(raw, 'id') ?? ''
  const tag = readString(raw, 'type')
  if (!tag) {
    return null
  }
  const type =
    ITEM_TYPES.get(tag) ??
    (tag === 'command_execution'
      ? 'commandExecution'
      : tag === 'file_change'
        ? 'fileChange'
        : tag === 'Extension'
          ? (EXTENSIONS.get(String(raw.kind)) ?? 'extension')
          : tag[0]!.toLowerCase() + tag.slice(1))
  const item: CodexThreadItem = { ...raw, type, id }
  if (raw.status === 'in_progress') {
    item.status = 'inProgress'
  }
  if (!ITEM_TYPES.has(tag) && /^[A-Z]/.test(tag)) {
    item.persistedType = tag
  }
  if (type === 'commandExecution' && Array.isArray(raw.command)) {
    item.command = codexCommandPresentation(
      raw.command.filter((part): part is string => typeof part === 'string')
    )
    item.cwd = filesystemPath(raw.cwd)
    item.commandActions = commandActions(raw.parsed_cmd, raw.cwd)
    item.processId = raw.process_id
    item.source = raw.source === 'unified_exec_startup' ? 'unifiedExecStartup' : raw.source
    item.exitCode = raw.exit_code
    item.durationMs = durationMs(raw.duration)
    item.aggregatedOutput = raw.aggregated_output || undefined
    delete item.parsed_cmd
  } else if (type === 'dynamicToolCall') {
    // App Server drops the core error, which only a call cancelled before its result carries.
    const error = readString(raw, 'error')
    item.contentItems = error === null ? raw.content_items : [{ type: 'inputText', text: error }]
    item.durationMs = durationMs(raw.duration)
  } else if (type === 'fileChange' && !Array.isArray(raw.changes)) {
    item.changes = Object.entries(readRecord(raw.changes))
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([path, value]) => {
        const change = readRecord(value)
        const diff = change.unified_diff ?? change.content ?? ''
        return {
          path,
          // Same kind shape as App Server's PatchChangeKind, whose fields stay snake_case.
          kind: {
            type: change.type,
            ...(change.move_path == null ? {} : { move_path: change.move_path })
          },
          diff: change.move_path ? `${String(diff)}\n\nMoved to: ${String(change.move_path)}` : diff
        }
      })
    item.status = item.status ?? 'inProgress'
  } else if (type === 'userMessage') {
    if (raw.client_id !== undefined && item.clientId === undefined) {
      item.clientId = raw.client_id
    }
    if (Array.isArray(raw.content)) {
      item.content = raw.content.map((value) => {
        const part = readRecord(value)
        if (part.type === 'image' || part.type === 'Image' || part.type === 'input_image') {
          return { ...part, type: 'image', url: part.image_url ?? part.url }
        }
        return part.type === 'local_image' || part.type === 'LocalImage'
          ? { ...part, type: 'localImage' }
          : value
      })
    }
  } else if (type === 'agentMessage' && Array.isArray(raw.content) && raw.text === undefined) {
    item.text = raw.content.map((part) => readString(readRecord(part), 'text') ?? '').join('')
  } else if (type === 'reasoning') {
    item.summary = raw.summary_text ?? raw.summary
    item.content = raw.raw_content ?? raw.content
  } else if (type === 'imageGeneration') {
    item.savedPath = raw.savedPath ?? raw.saved_path
  }
  return item
}
