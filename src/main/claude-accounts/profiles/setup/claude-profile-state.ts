import {
  mergeSharedServers,
  privateClaudeEnv,
  selectSharedSettings
} from './claude-profile-private-settings'
import { withoutCopiedServers } from './claude-profile-copied-servers'
import { isPlainRecord } from '../../../../shared/validation/plain-record'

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

function pruneCopiedProjectServers(
  own: Record<string, unknown>,
  copied: unknown
): Record<string, unknown> {
  if (!isPlainRecord(own.mcpServers) || !isPlainRecord(copied)) {
    return own
  }
  const remaining = {
    ...withoutCopiedServers(own.mcpServers, copied),
    ...mergeSharedServers(own.mcpServers, {})
  }
  if (Object.keys(remaining).length === Object.keys(own.mcpServers).length) {
    return own
  }
  if (Object.keys(remaining).length > 0) {
    return { ...own, mcpServers: remaining }
  }
  const rest = { ...own }
  delete rest.mcpServers
  return rest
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
      const baseOwn =
        own && !isPlainRecord(entry.mcpServers)
          ? pruneCopiedProjectServers(own, copiedServers[path])
          : own
      projects[path] = {
        ...baseOwn,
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
  for (const [path, copied] of Object.entries(copiedServers)) {
    if (Object.hasOwn(source, path)) {
      continue
    }
    const own = projects[path]
    if (!isPlainRecord(own)) {
      continue
    }
    const pruned = pruneCopiedProjectServers(own, copied)
    if (pruned !== own) {
      if (Object.keys(pruned).length > 0) {
        projects[path] = pruned
      } else {
        delete projects[path]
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
  copiedServers: Record<string, unknown>
): Record<string, unknown> {
  const config = { ...current }
  for (const [key, value] of Object.entries(shared)) {
    if (key === 'hasCompletedOnboarding') {
      if (!Object.hasOwn(current, key)) {
        config[key] = true
      }
    } else if (key === 'customApiKeyResponses' && isPlainRecord(value)) {
      config[key] = mergeRejectedApiKeys(current[key], value)
    } else if (key === 'projects' && isPlainRecord(value)) {
      config[key] = mergeProjects(current[key], value, copiedServers)
    } else if (key === 'env' && isPlainRecord(value)) {
      config.env = { ...value, ...privateClaudeEnv(current.env) }
    } else if (key === 'mcpServers' && isPlainRecord(current[key]) && isPlainRecord(value)) {
      config[key] = { ...current[key], ...mergeSharedServers(current[key], value) }
    } else {
      config[key] = value
    }
  }
  if (
    !Object.hasOwn(shared, 'projects') &&
    Object.keys(copiedServers).length > 0 &&
    isPlainRecord(current.projects)
  ) {
    const projects = mergeProjects(current.projects, {}, copiedServers)
    if (isPlainRecord(projects)) {
      if (Object.keys(projects).length > 0 || Object.keys(current.projects).length === 0) {
        config.projects = projects
      } else {
        delete config.projects
      }
    }
  }
  return config
}
