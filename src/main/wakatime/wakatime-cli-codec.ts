import { basename } from 'node:path'
import type {
  WakaTimeActivityEvent,
  WakaTimeApiKeySource,
  WakaTimeCurrentActivity,
  WakaTimeSettings,
  WakaTimeTodayBreakdownItem,
  WakaTimeTodaySummary
} from '../../shared/wakatime/wakatime-types'
import { getWakaTimeConfigPath, getWakaTimeLogPath } from './wakatime-config-file'

type ExtraHeartbeatPayload = {
  entity: string
  type: string
  category: string
  time: number
  is_write?: boolean
  is_unsaved_entity?: boolean
  lineno?: number
  cursorpos?: number
  lines?: number
  project?: string
  alternate_project?: string
  project_folder?: string
  branch?: string
  alternate_branch?: string
  language?: string
}

export function getWakaTimeEntityLabel(event: WakaTimeActivityEvent): string {
  if (event.entityType === 'domain' || event.entityType === 'url' || event.entityType === 'app') {
    return event.entity
  }
  const normalized = event.entity.replace(/\\/g, '/')
  return basename(normalized) || event.entity
}

export function createWakaTimeCurrentActivity(
  event: WakaTimeActivityEvent,
  updatedAt: number
): WakaTimeCurrentActivity {
  return {
    entity: event.entity,
    entityLabel: getWakaTimeEntityLabel(event),
    entityType: event.entityType,
    category: event.category,
    source: event.source,
    project: event.project ?? null,
    branch: event.branch ?? null,
    updatedAt
  }
}

export function matchesWakaTimeExcludePattern(
  entity: string,
  patterns: readonly string[]
): boolean {
  if (patterns.length === 0) {
    return false
  }
  const normalized = entity.replace(/\\/g, '/').toLowerCase()
  for (const rawPattern of patterns) {
    const pattern = rawPattern.trim().replace(/\\/g, '/').toLowerCase()
    if (!pattern) {
      continue
    }
    if (
      normalized.includes(`/${pattern}/`) ||
      normalized.endsWith(`/${pattern}`) ||
      normalized === pattern
    ) {
      return true
    }
  }
  return false
}

export function isWakaTimeSourceEnabled(
  source: WakaTimeActivityEvent['source'],
  settings: WakaTimeSettings
): boolean {
  switch (source) {
    case 'editor':
    case 'editor-save':
    case 'editor-read':
      return settings.trackEditor
    case 'terminal':
      return settings.trackTerminal
    case 'agent':
      return settings.trackAgents
    case 'git-review':
      return settings.trackGitReview
    case 'browser':
      return settings.trackBrowser
    case 'relay':
      return settings.relayModeEnabled
    case 'workspace':
      return true
  }
}

export function resolveWakaTimeSkipStage(
  event: WakaTimeActivityEvent,
  entity: string,
  settings: WakaTimeSettings,
  paused: boolean
): 'skipped_disabled' | 'skipped_paused' | 'skipped_excluded' | null {
  if (!settings.enabled || !isWakaTimeSourceEnabled(event.source, settings)) {
    return 'skipped_disabled'
  }
  if (paused) {
    return 'skipped_paused'
  }
  if (
    event.entityType === 'file' &&
    matchesWakaTimeExcludePattern(entity, settings.excludePatterns)
  ) {
    return 'skipped_excluded'
  }
  return null
}

export function buildWakaTimeBaseCliArgs(options: {
  pluginUserAgent: string
  apiKey: string | null
  apiKeySource: WakaTimeApiKeySource
  apiUrl: string
}): string[] {
  const args: string[] = ['--plugin', options.pluginUserAgent]
  if (
    options.apiKey &&
    (options.apiKeySource === 'orca' ||
      options.apiKeySource === 'env' ||
      options.apiKeySource === 'vault')
  ) {
    args.push('--key', options.apiKey)
  }
  if (options.apiUrl) {
    args.push('--api-url', options.apiUrl)
  }
  args.push('--config', getWakaTimeConfigPath(), '--log-file', getWakaTimeLogPath())
  return args
}

export function buildWakaTimeHeartbeatArgs(
  baseArgs: readonly string[],
  event: WakaTimeActivityEvent,
  hasExtras: boolean,
  options?: { syncAiHeartbeats?: boolean }
): string[] {
  const args = [...baseArgs]
  args.push(
    '--entity',
    event.entity,
    '--entity-type',
    event.entityType,
    '--category',
    event.category,
    '--time',
    (event.time ?? Date.now() / 1000).toFixed(3)
  )
  if (event.isWrite) {
    args.push('--write')
  }
  if (event.isUnsavedEntity) {
    args.push('--is-unsaved-entity')
  }
  if (typeof event.lineNumber === 'number' && event.lineNumber > 0) {
    args.push('--lineno', String(event.lineNumber))
  }
  if (typeof event.cursorPos === 'number' && event.cursorPos > 0) {
    args.push('--cursorpos', String(event.cursorPos))
  }
  if (typeof event.linesInFile === 'number' && event.linesInFile > 0) {
    args.push('--lines-in-file', String(event.linesInFile))
  }
  if (event.language) {
    args.push('--language', event.language)
  }
  if (event.project) {
    args.push(event.isRemote ? '--project' : '--alternate-project', event.project)
  }
  if (event.projectFolder && !event.isRemote) {
    args.push('--project-folder', event.projectFolder)
  }
  if (event.branch) {
    args.push('--alternate-branch', event.branch)
  }
  if (hasExtras) {
    args.push('--extra-heartbeats')
  }
  if (options?.syncAiHeartbeats === false) {
    args.push('--sync-ai-disabled')
  }
  return args
}

export function serializeExtraHeartbeats(events: readonly WakaTimeActivityEvent[]): string {
  const payloads: ExtraHeartbeatPayload[] = events.map((event) => {
    const payload: ExtraHeartbeatPayload = {
      entity: event.entity,
      type: event.entityType,
      category: event.category,
      time: event.time ?? Date.now() / 1000
    }
    if (event.isWrite) {
      payload.is_write = true
    }
    if (event.isUnsavedEntity) {
      payload.is_unsaved_entity = true
    }
    if (typeof event.lineNumber === 'number' && event.lineNumber > 0) {
      payload.lineno = event.lineNumber
    }
    if (typeof event.cursorPos === 'number' && event.cursorPos > 0) {
      payload.cursorpos = event.cursorPos
    }
    if (typeof event.linesInFile === 'number' && event.linesInFile > 0) {
      payload.lines = event.linesInFile
    }
    if (event.project) {
      if (event.isRemote) {
        payload.project = event.project
      } else {
        payload.alternate_project = event.project
      }
    }
    if (event.projectFolder && !event.isRemote) {
      payload.project_folder = event.projectFolder
    }
    if (event.branch) {
      payload.alternate_branch = event.branch
    }
    if (event.language) {
      payload.language = event.language
    }
    return payload
  })
  return `${JSON.stringify(payloads)}\n`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object'
}

function parseBreakdownItems(value: unknown): WakaTimeTodayBreakdownItem[] {
  if (!Array.isArray(value)) {
    return []
  }
  const items: WakaTimeTodayBreakdownItem[] = []
  for (const entry of value) {
    if (
      isRecord(entry) &&
      typeof entry.name === 'string' &&
      typeof entry.text === 'string' &&
      typeof entry.total_seconds === 'number'
    ) {
      items.push({ name: entry.name, text: entry.text, totalSeconds: entry.total_seconds })
      if (items.length >= 8) {
        break
      }
    }
  }
  return items
}

export function parseWakaTimeTodayJson(
  raw: string,
  source: 'oauth' | 'cli' = 'cli'
): WakaTimeTodaySummary | null {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!isRecord(parsed)) {
      return null
    }
    // OAuth /summaries?range=today returns { data: [{ grand_total, projects, categories }] };
    // CLI --today --output raw-json returns { data: { grand_total, projects, categories } };
    // CLI --today --output json returns { text: "2 hrs 14 mins", has_team_features: true }.
    const dataNode = Array.isArray(parsed.data)
      ? isRecord(parsed.data[0])
        ? parsed.data[0]
        : null
      : isRecord(parsed.data)
        ? parsed.data
        : parsed

    const grandTotal = dataNode && isRecord(dataNode.grand_total) ? dataNode.grand_total : null
    const rawText =
      typeof grandTotal?.text === 'string' && grandTotal.text.trim().length > 0
        ? grandTotal.text.trim()
        : typeof parsed.text === 'string' && parsed.text.trim().length > 0
          ? parsed.text.trim()
          : '0 mins'
    const totalSeconds =
      typeof grandTotal?.total_seconds === 'number' ? grandTotal.total_seconds : 0
    return {
      text: rawText,
      totalSeconds,
      projects: dataNode ? parseBreakdownItems(dataNode.projects) : [],
      categories: dataNode ? parseBreakdownItems(dataNode.categories) : [],
      fetchedAt: Date.now(),
      source
    }
  } catch {
    return null
  }
}
