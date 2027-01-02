import {
  mergeSharedServers,
  privateClaudeEnv,
  selectSharedSettings
} from './claude-profile-private-settings'
import { createHash } from 'node:crypto'
import { withoutCopiedServers } from './claude-profile-copied-servers'
import { isPlainRecord } from '#shared/validation/plain-record'

// Unknown state belongs to the profile; only deliberate user configuration is shared.
const SHARED_CONFIG_KEYS = [
  'installMethod',
  'autoUpdates',
  'autoUpdatesProtectedForNative',
  'theme',
  'verbose',
  'preferredNotifChannel',
  'shiftEnterKeyBindingInstalled',
  'editorMode',
  'hasUsedBackslashReturn',
  'autoCompactEnabled',
  'autoScrollEnabled',
  'showTurnDuration',
  'externalEditorContext',
  'showMessageTimestamps',
  'diffTool',
  'env',
  'todoFeatureEnabled',
  'showExpandedTodos',
  'briefTranscript',
  'diffSidebarOpen',
  'messageIdleNotifThresholdMs',
  'autoConnectIde',
  'autoInstallIdeExtension',
  'fileCheckpointingEnabled',
  'terminalProgressBarEnabled',
  'showStatusInTerminalTab',
  'taskCompleteNotifEnabled',
  'inputNeededNotifEnabled',
  'agentPushNotifEnabled',
  'respectGitignore',
  'claudeInChromeDefaultEnabled',
  'hasCompletedClaudeInChromeOnboarding',
  'lspRecommendationDisabled',
  'lspRecommendationNeverPlugins',
  'copyFullResponse',
  'copyOnSelect',
  'leftArrowOpensAgents',
  'defaultToAgentsView',
  'prStatusFooterEnabled',
  'remoteControlAtStartup',
  'autoUploadSessions',
  'autoAddRemoteControlDaemonWorker',
  'remoteDialogSeen',
  'workflowSizeGuideline',
  'favoritePlugins',
  'preferTmuxOverIterm2',
  'codeReviewLastEffort',
  'codeReviewLastMaxFindings',
  'bypassPermissionsModeAccepted',
  'mcpServers'
] as const

const SHARED_PROJECT_KEYS = [
  'allowedTools',
  'mcpContextUris',
  'mcpServers',
  'enabledMcpjsonServers',
  'disabledMcpjsonServers',
  'hasClaudeMdExternalIncludesApproved',
  'hasTrustDialogAccepted'
] as const

function selectConfigFields(
  source: Record<string, unknown>,
  keys: readonly string[]
): Record<string, unknown> {
  return Object.fromEntries(
    keys.filter((key) => Object.hasOwn(source, key)).map((key) => [key, source[key]])
  )
}

export function selectSharedClaudeProfileState(
  source: Record<string, unknown>
): Record<string, unknown> {
  const shared = selectSharedSettings(selectConfigFields(source, SHARED_CONFIG_KEYS))
  if (isPlainRecord(source.projects)) {
    const projects: Record<string, unknown> = {}
    for (const [path, entry] of Object.entries(source.projects)) {
      if (isPlainRecord(entry)) {
        const selected = selectSharedSettings(selectConfigFields(entry, SHARED_PROJECT_KEYS))
        if (Object.keys(selected).length > 0) {
          projects[path] = selected
        }
      }
    }
    if (Object.keys(projects).length > 0) {
      shared.projects = projects
    }
  }
  if (source.hasCompletedOnboarding === true) {
    shared.hasCompletedOnboarding = true
  }
  if (
    isPlainRecord(source.customApiKeyResponses) &&
    Array.isArray(source.customApiKeyResponses.rejected)
  ) {
    const rejected = source.customApiKeyResponses.rejected.filter(
      (value) => typeof value === 'string'
    )
    if (rejected.length > 0) {
      shared.customApiKeyResponses = { rejected }
    }
  }
  return shared
}

/** Removes unedited copies from projects whose default no longer has MCP servers. */
function dropRemovedCopies(
  current: Record<string, unknown>,
  copiedServers: Record<string, unknown>,
  nextCopiedServers: Record<string, unknown>
): Record<string, unknown> {
  const projects = { ...current }
  for (const [path, copied] of Object.entries(copiedServers)) {
    const own = projects[path]
    if (
      Object.hasOwn(nextCopiedServers, path) ||
      !isPlainRecord(own) ||
      !isPlainRecord(own.mcpServers)
    ) {
      continue
    }
    const { mcpServers, ...rest } = own
    const kept = withoutCopiedServers(mcpServers, copied)
    if (Object.keys(kept).length > 0) {
      projects[path] = { ...own, mcpServers: kept }
    } else if (Object.keys(rest).length > 0) {
      projects[path] = rest
    } else {
      delete projects[path]
    }
  }
  return projects
}

function mergeProjects(
  current: unknown,
  source: Record<string, unknown>,
  copiedServers: Record<string, unknown>
): unknown {
  if (current !== undefined && !isPlainRecord(current)) {
    return current
  }
  const projects: Record<string, unknown> = { ...current }
  for (const [path, entry] of Object.entries(source)) {
    const own = projects[path]
    if (isPlainRecord(entry) && (own === undefined || isPlainRecord(own))) {
      projects[path] = {
        ...own,
        ...entry,
        ...(isPlainRecord(entry.mcpServers)
          ? {
              mcpServers: {
                ...withoutCopiedServers(own?.mcpServers, copiedServers[path]),
                ...mergeSharedServers(own?.mcpServers, entry.mcpServers)
              }
            }
          : {}),
        ...(own?.hasTrustDialogAccepted === true ? { hasTrustDialogAccepted: true } : {})
      }
    }
  }
  return projects
}

function mergeRejectedApiKeys(current: unknown, source: Record<string, unknown>): unknown {
  if (current !== undefined && !isPlainRecord(current)) {
    return current
  }
  const previous = current?.rejected
  if ((previous !== undefined && !Array.isArray(previous)) || !Array.isArray(source.rejected)) {
    return current
  }
  const rejected = [...(previous ?? [])]
  const seen = new Set(rejected)
  for (const value of source.rejected) {
    if (!seen.has(value)) {
      seen.add(value)
      rejected.push(value)
    }
  }
  return { ...current, rejected }
}

export function mergeClaudeProfileState(
  current: Record<string, unknown>,
  shared: Record<string, unknown>,
  copiedServers: Record<string, unknown>,
  nextCopiedServers: Record<string, unknown>
): Record<string, unknown> {
  const config = { ...current }
  if (isPlainRecord(current.projects)) {
    config.projects = dropRemovedCopies(current.projects, copiedServers, nextCopiedServers)
  }
  for (const [key, value] of Object.entries(shared)) {
    if (key === 'hasCompletedOnboarding') {
      if (!Object.hasOwn(current, key)) {
        config[key] = true
      }
    } else if (key === 'customApiKeyResponses' && isPlainRecord(value)) {
      config[key] = mergeRejectedApiKeys(current[key], value)
    } else if (key === 'projects' && isPlainRecord(value)) {
      config[key] = mergeProjects(config[key], value, copiedServers)
    } else if (key === 'env' && isPlainRecord(value)) {
      config.env = { ...value, ...privateClaudeEnv(current.env) }
    } else if (key === 'mcpServers' && isPlainRecord(current[key]) && isPlainRecord(value)) {
      config[key] = { ...current[key], ...mergeSharedServers(current[key], value) }
    } else {
      config[key] = value
    }
  }
  return config
}

/** Digests of what a source contributed, so values are compared without storing secrets again. */
export type ClaudeProfileStateRecord = {
  keys: Record<string, string>
  mcpServers: Record<string, string>
  projects: Record<string, Record<string, string>>
}

function digest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

function digestEntries(value: unknown): Record<string, string> {
  return isPlainRecord(value)
    ? Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, digest(entry)]))
    : {}
}

const ENTRY_MERGED_KEYS = new Set([
  'projects',
  'mcpServers',
  'customApiKeyResponses',
  'hasCompletedOnboarding'
])

export function recordClaudeProfileState(
  shared: Record<string, unknown>
): ClaudeProfileStateRecord {
  const projects = isPlainRecord(shared.projects) ? shared.projects : {}
  return {
    keys: Object.fromEntries(
      Object.entries(shared)
        .filter(([key]) => !ENTRY_MERGED_KEYS.has(key))
        .map(([key, value]) => [key, digest(value)])
    ),
    mcpServers: digestEntries(shared.mcpServers),
    projects: Object.fromEntries(
      Object.entries(projects).map(([path, entry]) => [path, digestEntries(entry)])
    )
  }
}

// Delete each name the old source gave that the new one lacks, unless the profile changed it since.
function retireEntries(
  current: Record<string, unknown>,
  given: Record<string, string>,
  kept: (name: string) => boolean
): Record<string, unknown> {
  const next = { ...current }
  for (const [name, recorded] of Object.entries(given)) {
    if (!kept(name) && Object.hasOwn(next, name) && digest(next[name]) === recorded) {
      delete next[name]
    }
  }
  return next
}

/** Remove what the previous source contributed and `shared` no longer does, before merging it. */
export function retireClaudeProfileState(
  current: Record<string, unknown>,
  previous: ClaudeProfileStateRecord,
  shared: Record<string, unknown>
): Record<string, unknown> {
  const config = retireEntries(current, previous.keys, (key) => Object.hasOwn(shared, key))
  const sharedServers = isPlainRecord(shared.mcpServers) ? shared.mcpServers : {}
  if (isPlainRecord(config.mcpServers)) {
    config.mcpServers = retireEntries(config.mcpServers, previous.mcpServers, (name) =>
      Object.hasOwn(sharedServers, name)
    )
  }
  const sharedProjects = isPlainRecord(shared.projects) ? shared.projects : {}
  if (isPlainRecord(config.projects)) {
    const projects: Record<string, unknown> = { ...config.projects }
    for (const [path, given] of Object.entries(previous.projects)) {
      const own = projects[path]
      const next = isPlainRecord(sharedProjects[path]) ? sharedProjects[path] : {}
      if (isPlainRecord(own)) {
        const kept = retireEntries(own, given, (key) => Object.hasOwn(next, key))
        if (Object.keys(kept).length > 0) {
          projects[path] = kept
        } else {
          delete projects[path]
        }
      }
    }
    config.projects = projects
  }
  return config
}

/** Recorded projects whose default entry is malformed: only a missing one counts as removed. */
export function malformedProjectRecords(
  previous: ClaudeProfileStateRecord,
  source: Record<string, unknown>
): ClaudeProfileStateRecord['projects'] {
  const { projects = {} } = source
  return Object.fromEntries(
    Object.entries(previous.projects).filter(
      ([path]) =>
        !isPlainRecord(projects) ||
        (Object.hasOwn(projects, path) && !isPlainRecord(projects[path]))
    )
  )
}

/** What either record names; where both name an entry, the newer source's digest. */
export function unionClaudeProfileStateRecords(
  previous: ClaudeProfileStateRecord,
  next: ClaudeProfileStateRecord
): ClaudeProfileStateRecord {
  const projects: Record<string, Record<string, string>> = { ...previous.projects }
  for (const [path, entry] of Object.entries(next.projects)) {
    projects[path] = { ...projects[path], ...entry }
  }
  return {
    keys: { ...previous.keys, ...next.keys },
    mcpServers: { ...previous.mcpServers, ...next.mcpServers },
    projects
  }
}
