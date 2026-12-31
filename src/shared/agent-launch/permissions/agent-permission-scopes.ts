import { isTuiAgent } from '../catalog/tui-agent-config'
import type { TuiAgent } from '../catalog/tui-agent'
import {
  isAgentChatPermissionMode,
  type AgentChatPermissionMode
} from './agent-chat-permission-values'
import {
  folderPermissionRuleMatchDepth,
  isStrictAncestorPermissionFolder,
  isValidAgentPermissionFolderPath,
  normalizeAgentPermissionFolderPath
} from './agent-permission-folder-path'

export {
  folderPermissionRuleMatchDepth,
  isValidAgentPermissionFolderPath,
  normalizeAgentPermissionFolderPath
}

type PermissionChoice = 'own' | AgentChatPermissionMode

const MAX_SCOPE_KEY_LENGTH = 4096
const MAX_SCOPE_ENTRIES = 512
const FORBIDDEN_RECORD_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

export type AgentPermissionScopeOverride = {
  default?: PermissionChoice
  overrides?: Partial<Record<TuiAgent, PermissionChoice>>
}

export type AgentPermissionScopedSettings = {
  agentPermissionDefault?: PermissionChoice
  agentPermissionOverrides?: Partial<Record<TuiAgent, PermissionChoice>>
  agentPermissionProjects?: Record<string, AgentPermissionScopeOverride>
  agentPermissionFolders?: Record<string, AgentPermissionScopeOverride>
}

export type AgentPermissionScopeTarget = {
  /** Orca project / repo ID (`repo.id`) when the workspace belongs to a registered project. */
  projectId?: string | null
  /** Registered project root path on the execution host, used to rank project vs ancestor folders. */
  projectRootPath?: string | null
  /** Human-readable project display name for UI source labels. */
  projectName?: string | null
  /** Working directory path on the execution host (realpath-resolved on host launches). */
  cwd?: string | null
  /** Execution host platform. */
  platform?: NodeJS.Platform
}

export type AgentPermissionScopeOrigin = 'project' | 'folder'

export type AgentPermissionResolutionSource =
  | 'explicit'
  | 'folder-agent'
  | 'folder-default'
  | 'project-agent'
  | 'project-default'
  | 'global-agent'
  | 'global-default'

export type ResolvedScopedAgentPermission = {
  choice: PermissionChoice
  source: AgentPermissionResolutionSource
  scopeOrigin?: AgentPermissionScopeOrigin
  scopeKey?: string
  scopeLabel?: string
}

function isChoice(value: unknown): value is PermissionChoice {
  return value === 'own' || isAgentChatPermissionMode(value)
}

function isSafeRecordKey(key: string): boolean {
  return key.length > 0 && key.length <= MAX_SCOPE_KEY_LENGTH && !FORBIDDEN_RECORD_KEYS.has(key)
}

export function normalizeAgentPermissionScopeOverride(
  value: unknown
): AgentPermissionScopeOverride | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null
  }
  const record: Record<string, unknown> = Object.fromEntries(Object.entries(value))
  const defaultChoice = isChoice(record.default) ? record.default : undefined
  const overrides: Partial<Record<TuiAgent, PermissionChoice>> = {}
  if (
    record.overrides &&
    typeof record.overrides === 'object' &&
    !Array.isArray(record.overrides)
  ) {
    for (const [agent, choice] of Object.entries(record.overrides)) {
      if (isTuiAgent(agent) && isChoice(choice)) {
        overrides[agent] = choice
      }
    }
  }
  const hasOverrides = Object.keys(overrides).length > 0
  if (defaultChoice === undefined && !hasOverrides) {
    return null
  }
  return {
    ...(defaultChoice !== undefined ? { default: defaultChoice } : {}),
    ...(hasOverrides ? { overrides } : {})
  }
}

export function normalizeAgentPermissionProjects(
  value: unknown
): Record<string, AgentPermissionScopeOverride> {
  const result: Record<string, AgentPermissionScopeOverride> = {}
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return result
  }
  let count = 0
  for (const [rawId, rawScope] of Object.entries(value)) {
    if (count >= MAX_SCOPE_ENTRIES) {
      break
    }
    const projectId = rawId.trim()
    if (!isSafeRecordKey(projectId) || projectId.includes('\0')) {
      continue
    }
    const scope = normalizeAgentPermissionScopeOverride(rawScope)
    if (scope) {
      result[projectId] = scope
      count += 1
    }
  }
  return result
}

export function normalizeAgentPermissionFolders(
  value: unknown
): Record<string, AgentPermissionScopeOverride> {
  const result: Record<string, AgentPermissionScopeOverride> = {}
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return result
  }
  let count = 0
  for (const [rawPath, rawScope] of Object.entries(value)) {
    if (count >= MAX_SCOPE_ENTRIES) {
      break
    }
    const normalizedPath = normalizeAgentPermissionFolderPath(rawPath, { rejectTraversal: true })
    if (!normalizedPath || !isSafeRecordKey(normalizedPath)) {
      continue
    }
    const scope = normalizeAgentPermissionScopeOverride(rawScope)
    if (scope) {
      result[normalizedPath] = scope
      count += 1
    }
  }
  return result
}

type RankedScopeCandidate = {
  origin: AgentPermissionScopeOrigin
  key: string
  label: string
  override: AgentPermissionScopeOverride
}

function resolveCandidateScopes(
  settings: AgentPermissionScopedSettings | null | undefined,
  target: AgentPermissionScopeTarget | null | undefined
): RankedScopeCandidate[] {
  if (!settings || !target) {
    return []
  }
  const matchedFolders: {
    key: string
    depth: number
    length: number
    override: AgentPermissionScopeOverride
    broaderThanProject: boolean
  }[] = []
  const cwd = target.cwd ? normalizeAgentPermissionFolderPath(target.cwd) : null
  const projectRoot = target.projectRootPath
    ? normalizeAgentPermissionFolderPath(target.projectRootPath)
    : null

  if (cwd && settings.agentPermissionFolders) {
    for (const [rulePath, rawOverride] of Object.entries(settings.agentPermissionFolders)) {
      const normalizedRule = normalizeAgentPermissionFolderPath(rulePath, {
        rejectTraversal: true
      })
      if (!normalizedRule) {
        continue
      }
      const override = normalizeAgentPermissionScopeOverride(rawOverride)
      if (!override) {
        continue
      }
      const depth = folderPermissionRuleMatchDepth(normalizedRule, cwd)
      if (depth === null) {
        continue
      }
      matchedFolders.push({
        key: normalizedRule,
        depth,
        length: normalizedRule.length,
        override,
        broaderThanProject:
          projectRoot !== null && isStrictAncestorPermissionFolder(normalizedRule, projectRoot)
      })
    }
  }

  matchedFolders.sort((left, right) => {
    if (right.depth !== left.depth) {
      return right.depth - left.depth
    }
    if (right.length !== left.length) {
      return right.length - left.length
    }
    return left.key.localeCompare(right.key)
  })

  const projectId = target.projectId?.trim() || null
  const projectOverride =
    projectId && settings.agentPermissionProjects
      ? normalizeAgentPermissionScopeOverride(settings.agentPermissionProjects[projectId])
      : null

  const specificFolders: RankedScopeCandidate[] = matchedFolders
    .filter((entry) => !entry.broaderThanProject)
    .map((entry) => ({
      origin: 'folder',
      key: entry.key,
      label: entry.key,
      override: entry.override
    }))

  const broaderFolders: RankedScopeCandidate[] = matchedFolders
    .filter((entry) => entry.broaderThanProject)
    .map((entry) => ({
      origin: 'folder',
      key: entry.key,
      label: entry.key,
      override: entry.override
    }))

  const projectCandidate: RankedScopeCandidate[] =
    projectId && projectOverride
      ? [
          {
            origin: 'project',
            key: projectId,
            label: target.projectName?.trim() || projectId,
            override: projectOverride
          }
        ]
      : []

  return [...specificFolders, ...projectCandidate, ...broaderFolders]
}

/**
 * Resolves the effective permission using the exact 5-level precedence:
 * 1. Explicit choice in chat/launch
 * 2. Scope (folder/project) + agent override
 * 3. Scope (folder/project) default
 * 4. Global per-agent override
 * 5. Global default
 */
export function resolveScopedAgentPermission(
  agent: string,
  settings: AgentPermissionScopedSettings | null | undefined,
  target?: AgentPermissionScopeTarget | null,
  explicitChoice?: PermissionChoice | null
): ResolvedScopedAgentPermission {
  if (isChoice(explicitChoice)) {
    return { choice: explicitChoice, source: 'explicit' }
  }
  const candidates = resolveCandidateScopes(settings, target)
  const knownTuiAgent = isTuiAgent(agent) ? agent : null
  for (const candidate of candidates) {
    if (knownTuiAgent) {
      const agentOverride = candidate.override.overrides?.[knownTuiAgent]
      if (isChoice(agentOverride)) {
        return {
          choice: agentOverride,
          source: candidate.origin === 'folder' ? 'folder-agent' : 'project-agent',
          scopeOrigin: candidate.origin,
          scopeKey: candidate.key,
          scopeLabel: candidate.label
        }
      }
    }
    if (isChoice(candidate.override.default)) {
      return {
        choice: candidate.override.default,
        source: candidate.origin === 'folder' ? 'folder-default' : 'project-default',
        scopeOrigin: candidate.origin,
        scopeKey: candidate.key,
        scopeLabel: candidate.label
      }
    }
  }
  if (knownTuiAgent) {
    const globalOverride = settings?.agentPermissionOverrides?.[knownTuiAgent]
    if (isChoice(globalOverride)) {
      return { choice: globalOverride, source: 'global-agent' }
    }
  }
  const globalDefault = settings?.agentPermissionDefault
  return {
    choice: isChoice(globalDefault) ? globalDefault : 'own',
    source: 'global-default'
  }
}

function updateScopeRecord(
  current: Readonly<Record<string, AgentPermissionScopeOverride>> | undefined,
  key: string,
  choice: PermissionChoice | 'inherit',
  agent?: TuiAgent
): Record<string, AgentPermissionScopeOverride> {
  const next: Record<string, AgentPermissionScopeOverride> = { ...current }
  const existing = next[key]
  const overrides: Partial<Record<TuiAgent, PermissionChoice>> = { ...existing?.overrides }
  let defaultChoice = existing?.default
  if (agent) {
    if (choice === 'inherit') {
      delete overrides[agent]
    } else {
      overrides[agent] = choice
    }
  } else if (choice === 'inherit') {
    defaultChoice = undefined
  } else {
    defaultChoice = choice
  }
  const cleaned = normalizeAgentPermissionScopeOverride({
    ...(defaultChoice !== undefined ? { default: defaultChoice } : {}),
    ...(Object.keys(overrides).length > 0 ? { overrides } : {})
  })
  if (cleaned) {
    next[key] = cleaned
  } else {
    delete next[key]
  }
  return next
}

export function applyProjectAgentPermission(
  settings: AgentPermissionScopedSettings,
  projectId: string,
  choice: PermissionChoice | 'inherit',
  agent?: TuiAgent
): Pick<AgentPermissionScopedSettings, 'agentPermissionProjects'> {
  const key = projectId.trim()
  if (!isSafeRecordKey(key) || key.includes('\0')) {
    throw new Error('Project ID must be a non-empty identifier')
  }
  if (choice !== 'inherit' && !isChoice(choice)) {
    throw new Error('Unknown agent permission choice')
  }
  return {
    agentPermissionProjects: updateScopeRecord(
      normalizeAgentPermissionProjects(settings.agentPermissionProjects),
      key,
      choice,
      agent
    )
  }
}

export function removeProjectAgentPermission(
  settings: AgentPermissionScopedSettings,
  projectId: string
): Pick<AgentPermissionScopedSettings, 'agentPermissionProjects'> {
  const key = projectId.trim()
  const next = normalizeAgentPermissionProjects(settings.agentPermissionProjects)
  delete next[key]
  return { agentPermissionProjects: next }
}

export function applyFolderAgentPermission(
  settings: AgentPermissionScopedSettings,
  folderPath: string,
  choice: PermissionChoice | 'inherit',
  agent?: TuiAgent
): Pick<AgentPermissionScopedSettings, 'agentPermissionFolders'> {
  const normalizedPath = normalizeAgentPermissionFolderPath(folderPath, { rejectTraversal: true })
  if (!normalizedPath || !isSafeRecordKey(normalizedPath)) {
    throw new Error('Folder permission override requires an absolute host path without ..')
  }
  if (choice !== 'inherit' && !isChoice(choice)) {
    throw new Error('Unknown agent permission choice')
  }
  return {
    agentPermissionFolders: updateScopeRecord(
      normalizeAgentPermissionFolders(settings.agentPermissionFolders),
      normalizedPath,
      choice,
      agent
    )
  }
}

export function removeFolderAgentPermission(
  settings: AgentPermissionScopedSettings,
  folderPath: string
): Pick<AgentPermissionScopedSettings, 'agentPermissionFolders'> {
  const normalizedPath = normalizeAgentPermissionFolderPath(folderPath, { rejectTraversal: true })
  const next = normalizeAgentPermissionFolders(settings.agentPermissionFolders)
  if (normalizedPath) {
    delete next[normalizedPath]
  }
  delete next[folderPath]
  return { agentPermissionFolders: next }
}

/**
 * Projects a settings slice with the resolved scoped permission applied for `agent`,
 * preserving all other settings and never mutating the input object.
 */
export function settingsWithResolvedScopedPermission<T extends AgentPermissionScopedSettings>(
  agent: TuiAgent,
  settings: T,
  resolved: ResolvedScopedAgentPermission
): T {
  if (!resolved.scopeOrigin) {
    return settings
  }
  return {
    ...settings,
    agentPermissionDefault: settings.agentPermissionDefault ?? 'own',
    agentPermissionOverrides: {
      ...settings.agentPermissionOverrides,
      [agent]: resolved.choice
    }
  }
}

export function hasScopedAgentPermissionOverrides(
  settings: AgentPermissionScopedSettings | null | undefined
): boolean {
  return (
    Object.keys(settings?.agentPermissionProjects ?? {}).length > 0 ||
    Object.keys(settings?.agentPermissionFolders ?? {}).length > 0
  )
}
