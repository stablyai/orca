import type { NativeChatToolCallBlock } from '../../../../shared/native-chat/native-chat-types'
import type { NativeChatLiveLine } from '../../../../shared/native-chat/transcript/row-content/native-chat-live-line'
import { isCommandToolName } from '../../../../shared/native-chat/tools/native-chat-tool-activity'
import { nativeChatToolCategory } from '../../../../shared/native-chat/tools/native-chat-tool-icon'
import { nativeChatToolInputText } from '../../../../shared/native-chat/tools/native-chat-tool-input-text'
import {
  normalizeToolInput,
  toolFilePath
} from '../../../../shared/native-chat/tools/native-chat-tool-summary'

export type GentLiveWork = {
  /** The live turn's newest tool call. */
  latestCall: NativeChatToolCallBlock | null
  /** Its newest call still running, when the provider reports call state. */
  runningCall: NativeChatToolCallBlock | null
  /** A helper (subagent) still at work, by its task label. */
  helper: string | null
  /** What the live turn did last: a tool call, its words (the reply arriving), or anything else. */
  newest: 'call' | 'words' | 'other' | null
  /** When the person's prompt that opened the live turn landed. */
  startedAt: number | null
}

// Verbs an agent's own command summary starts with ("Check git status"), so "Checking git status" reads right.
const SUMMARY_VERBS = new Set([
  'add',
  'analyse',
  'analyze',
  'append',
  'apply',
  'build',
  'calculate',
  'call',
  'capture',
  'check',
  'clean',
  'clone',
  'close',
  'collect',
  'commit',
  'compare',
  'compute',
  'confirm',
  'convert',
  'copy',
  'count',
  'create',
  'delete',
  'display',
  'download',
  'edit',
  'ensure',
  'examine',
  'explore',
  'export',
  'extract',
  'fetch',
  'filter',
  'find',
  'fix',
  'format',
  'gather',
  'generate',
  'get',
  'grep',
  'import',
  'inspect',
  'install',
  'launch',
  'list',
  'load',
  'locate',
  'look',
  'make',
  'measure',
  'merge',
  'move',
  'navigate',
  'open',
  'parse',
  'plan',
  'preview',
  'print',
  'pull',
  'push',
  'query',
  'read',
  'remove',
  'rename',
  'render',
  'replace',
  'restart',
  'review',
  'run',
  'save',
  'scan',
  'search',
  'see',
  'send',
  'set',
  'show',
  'skim',
  'sort',
  'start',
  'stop',
  'summarise',
  'summarize',
  'take',
  'test',
  'try',
  'update',
  'upload',
  'use',
  'validate',
  'verify',
  'view',
  'wait',
  'write'
])

const DOUBLED_ENDING: Record<string, string> = {
  commit: 'committing',
  get: 'getting',
  grep: 'grepping',
  plan: 'planning',
  run: 'running',
  scan: 'scanning',
  see: 'seeing',
  set: 'setting',
  skim: 'skimming',
  stop: 'stopping'
}

function clauseAsOngoing(clause: string): string {
  const match = /^([A-Za-z]+)(.*)$/s.exec(clause)
  const word = match?.[1]
  const verb = word?.toLowerCase()
  if (!match || !word || !verb || !SUMMARY_VERBS.has(verb)) {
    return clause
  }
  const ongoing =
    DOUBLED_ENDING[verb] ?? (/[^e]e$/.test(verb) ? `${verb.slice(0, -1)}ing` : `${verb}ing`)
  const cased =
    word[0] === word[0]!.toUpperCase() ? `${ongoing[0]!.toUpperCase()}${ongoing.slice(1)}` : ongoing
  return `${cased}${match[2]}`
}

/** "Read SOUL.md, list folder and show date" → "Reading SOUL.md, listing folder and showing date". */
function asOngoing(summary: string): string {
  return summary
    .trim()
    .replace(/\.$/, '')
    .split(/(,\s+|\s+(?:and|then)\s+)/)
    .map((part, index) => (index % 2 === 0 ? clauseAsOngoing(part) : part))
    .join('')
}

// Claude tools outside Orca's step categories.
const STEP_BY_TOOL_NAME: Record<string, string> = {
  sendmessage: 'Messaging a helper',
  skill: 'Using a skill',
  toolsearch: 'Getting a tool ready'
}

function fileName(input: unknown): string | null {
  const path = toolFilePath(input)
  return path ? (path.split(/[\\/]/).findLast(Boolean) ?? path) : null
}

function webStep(input: unknown): string {
  const url = nativeChatToolInputText(input, 'url')
  if (url) {
    try {
      return `Reading ${new URL(url).hostname.replace(/^www\./, '')}`
    } catch {
      // Not a URL: fall through to the search wording.
    }
  }
  const normalized = normalizeToolInput(input)
  const query =
    normalized && typeof normalized === 'object' && 'query' in normalized
      ? String(normalized.query).trim()
      : ''
  return query ? `Searching the web for “${query}”` : 'Searching the web'
}

/** One tool call in plain words: the agent's own summary of a command first, else by kind of step. */
export function gentPlainToolStep(call: NativeChatToolCallBlock): string {
  if (isCommandToolName(call.name)) {
    const summary = nativeChatToolInputText(call.input, 'description')?.split('\n')[0]?.trim()
    if (summary) {
      return asOngoing(summary)
    }
  }
  const named = STEP_BY_TOOL_NAME[call.name.toLowerCase()]
  if (named) {
    return named
  }
  const file = fileName(call.input)
  switch (nativeChatToolCategory(call.name, call.mcpIdentity, call.input)) {
    case 'read':
      return file ? `Reading ${file}` : 'Reading files'
    case 'fileChange':
      return `${call.name.toLowerCase() === 'write' ? 'Writing' : 'Editing'} ${file ?? 'files'}`
    case 'search':
      return 'Searching files'
    case 'listFiles':
      return 'Looking through files'
    case 'webSearch':
      return webStep(call.input)
    case 'browser':
      return 'Browsing the web'
    case 'subAgentActivity': {
      const task = nativeChatToolInputText(call.input, 'description')?.trim()
      return task ? asOngoing(task) : 'Asking a helper'
    }
    case 'todoList':
      return 'Planning the steps'
    case 'mcpToolCall':
      return 'Using a connected app'
    case 'unknown':
      return 'Running a command'
    case 'other':
    case null:
      return 'Working'
  }
}

/** The working line's words: the step under way, a helper at work, what the provider says, thinking,
 *  and between two steps the one just done, so the line doesn't flicker. */
export function gentWorkingPhrase(work: GentLiveWork, line: NativeChatLiveLine): string {
  if (line.stopping) {
    return 'Stopping'
  }
  if (work.runningCall) {
    return gentPlainToolStep(work.runningCall)
  }
  if (work.helper) {
    return asOngoing(work.helper)
  }
  if (line.activityText) {
    return line.activityText
  }
  if (!line.thinking && work.latestCall && work.newest === 'call') {
    return gentPlainToolStep(work.latestCall)
  }
  return 'Thinking'
}
