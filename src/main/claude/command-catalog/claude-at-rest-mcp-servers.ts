import { readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import {
  isWindowsAbsolutePathLike,
  normalizeRuntimePathForComparison
} from '../../../shared/file-access/cross-platform-path'
import { mcpServerWorkspaceKeyOf } from '../../../shared/mcp-servers/mcp-servers'
import type { BotToolCredentialsReader } from '../../bots/tools/bot-tool-credentials'
import { readBotToolCredentialsReader } from '../../bots/tools/bot-tool-credentials-async'
import { botToolsPath } from '../../bots/tools/bot-tools-path'
import { botToolsEpoch } from '../../bots/tools/bot-tools-revision'
import { botToolSignInStatusOf } from '../../bots/tool-oauth/bot-tool-oauth-tokens'
import { isSecureOAuthEndpoint } from '../../bots/tool-oauth/secure-oauth-fetch'
import { readUserClaudeConfigDir } from '../../claude-accounts/profiles/claude-profile-paths'
import { agentAccountHomeEnv } from '../../mcp-servers/agent-account-home-env'
import { claudeGlobalConfigFile } from '../../mcp-servers/agent-configs/agent-mcp-config-locations'
import {
  parseAgentMcpConfigText,
  readAgentMcpServers,
  type AgentMcpConfigName,
  type AgentMcpConfigServer
} from '../../mcp-servers/agent-configs/agent-mcp-config-read'
import { agentOwnMcpConfig } from '../../mcp-servers/agent-own-mcp-server-names'
import { isMcpAgentBlocked } from '../../mcp-servers/mcp-agent-problems'
import { mcpHostListFolder } from '../../mcp-servers/mcp-host-list-folder'
import { mcpServerEntriesForLaunch } from '../../mcp-servers/mcp-host-list-launch'
import type { McpSkillsServer } from '../../mcp-skills/mcp-skills-client'
import { MCP_SKILL_SERVER_NAME } from '../structured/mcp-skills/claude-mcp-skills'

export type ClaudeAtRestHostMcpAccess = {
  allowed: boolean
  workspaceKey: string | null
}

export type ClaudeAtRestMcpServerTarget =
  | { kind: 'http'; server: Extract<McpSkillsServer, { transport: 'http' }> }
  | { kind: 'needs-auth'; name: string }

const comparePathKey = (value: string): string =>
  normalizeRuntimePathForComparison(isWindowsAbsolutePathLike(value) ? value : resolve(value))

const asRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : null

const addStringNames = (target: Set<string>, value: unknown): void => {
  for (const item of Array.isArray(value) ? value : []) {
    if (typeof item === 'string') {
      target.add(item)
    }
  }
}

type ClaudeMcpScope = { scope: 'user' | 'project'; projectPath?: string }

const claudeScopePriority = (source: ClaudeMcpScope): number =>
  source.scope === 'user' && source.projectPath ? 3 : source.scope === 'project' ? 2 : 1

const claudeScopeKey = (name: string, source: ClaudeMcpScope): string =>
  JSON.stringify([name, source.scope, source.projectPath ?? null])

function isHttpOrHttpsUrl(rawUrl: string): boolean {
  try {
    const protocol = new URL(rawUrl).protocol
    return protocol === 'http:' || protocol === 'https:'
  } catch {
    return false
  }
}

function isAtRestCredentialTransportSafe(rawUrl: string): boolean {
  try {
    return isSecureOAuthEndpoint(new URL(rawUrl))
  } catch {
    return false
  }
}

async function resolveClaudeGlobalConfigFilePath(env: NodeJS.ProcessEnv): Promise<string> {
  const configDir = env.CLAUDE_CONFIG_DIR?.trim() || readUserClaudeConfigDir(env, process.platform)
  return claudeGlobalConfigFile(
    { homeDir: homedir(), env, platform: process.platform, forLaunch: true },
    configDir
  )
}

/** Fail-closed `.mcp.json` approval check matching Claude CLI without trusting repo `projectSettings`. */
async function readClaudeProjectMcpJsonApproval(
  globalConfigFilePath: string,
  normalizedCwd: string,
  settings: unknown
): Promise<(serverName: string) => boolean> {
  const enabled = new Set<string>()
  const disabled = new Set<string>()
  let enableAll = false
  const root = asRecord(settings)
  addStringNames(disabled, asRecord(root?.effective)?.disabledMcpjsonServers)
  for (const rawSource of Array.isArray(root?.sources) ? root.sources : []) {
    const source = asRecord(rawSource)
    const sourceSettings = asRecord(source?.settings)
    if (!sourceSettings) {
      continue
    }
    addStringNames(disabled, sourceSettings.disabledMcpjsonServers)
    if (typeof source?.source === 'string' && source.source !== 'projectSettings') {
      if (sourceSettings.enableAllProjectMcpServers === true) {
        enableAll = true
      }
      addStringNames(enabled, sourceSettings.enabledMcpjsonServers)
    }
  }
  const text = await readFile(globalConfigFilePath, 'utf8').catch(() => null)
  const parsed = text === null ? null : parseAgentMcpConfigText(text, 'json')
  const projects = asRecord(parsed?.projects) ?? {}
  for (const [projectPath, rawProject] of Object.entries(projects)) {
    if (comparePathKey(projectPath) !== normalizedCwd) {
      continue
    }
    const project = asRecord(rawProject)
    if (project?.enableAllProjectMcpServers === true) {
      enableAll = true
    }
    addStringNames(enabled, project?.enabledMcpjsonServers)
    addStringNames(disabled, project?.disabledMcpjsonServers)
  }
  return (serverName: string) => !disabled.has(serverName) && (enableAll || enabled.has(serverName))
}

export async function resolveClaudeAtRestHttpMcpServers(input: {
  record: AgentSessionRecord
  cwd: string
  accountHomePath: string
  env: NodeJS.ProcessEnv
  settings?: unknown
  mcpConfigRefused: boolean
  strictMcpConfig?: boolean
  readOnly: boolean
  hostMcpAccess?: ClaudeAtRestHostMcpAccess
  hostListFolder?: () => string
}): Promise<ClaudeAtRestMcpServerTarget[]> {
  const targets: ClaudeAtRestMcpServerTarget[] = []
  let ownTaken = new Set<string>()
  // --strict-mcp-config excludes Claude's own config servers; never contact them at rest.
  if (!input.strictMcpConfig) {
    const env = agentAccountHomeEnv('claude', input.record.accountHome, input.env)
    const normalizedCwd = comparePathKey(input.cwd)
    const inFolder = (projectPath?: string): boolean =>
      !projectPath || comparePathKey(projectPath) === normalizedCwd
    const [ownConfig, ownEntries] = await Promise.all([
      agentOwnMcpConfig('claude', env, input.cwd),
      readAgentMcpServers(
        'claude',
        { homeDir: homedir(), env, platform: process.platform, forLaunch: true },
        { projectPath: input.cwd, skipProject: (projectPath) => !inFolder(projectPath) }
      )
    ])
    ownTaken = new Set([...ownConfig.names, ...ownConfig.folderDisabled])
    // Pick the winning scope before filtering to Orca-representable entries so an unrepresentable
    // higher-priority entry (e.g. `${ENV}` substitution or SSE) still shadows lower scopes.
    const winningScope = new Map<string, AgentMcpConfigName>()
    for (const entry of ownConfig.entries) {
      if (!inFolder(entry.projectPath)) {
        continue
      }
      const existing = winningScope.get(entry.name)
      if (!existing || claudeScopePriority(entry) >= claudeScopePriority(existing)) {
        winningScope.set(entry.name, entry)
      }
    }
    const parsedOwn = new Map(
      ownEntries
        .filter((entry) => inFolder(entry.source.projectPath))
        .map((entry) => [claudeScopeKey(entry.configName, entry.source), entry] as const)
    )
    const winningOwn = [...winningScope.values()]
      .map((winner) => parsedOwn.get(claudeScopeKey(winner.name, winner)))
      .filter((entry): entry is AgentMcpConfigServer => entry !== undefined)
    const needsProjectApproval = winningOwn.some((entry) => entry.source.scope === 'project')
    const isProjectApproved = needsProjectApproval
      ? await readClaudeProjectMcpJsonApproval(
          await resolveClaudeGlobalConfigFilePath(env),
          normalizedCwd,
          input.settings
        )
      : () => false
    for (const entry of winningOwn) {
      if (
        entry.source.disabled ||
        ownConfig.folderDisabled.has(entry.configName) ||
        !('url' in entry.server) ||
        !isHttpOrHttpsUrl(entry.server.url) ||
        !MCP_SKILL_SERVER_NAME.test(entry.configName) ||
        (entry.source.scope === 'project' && !isProjectApproved(entry.configName))
      ) {
        continue
      }
      targets.push({
        kind: 'http',
        server: {
          name: entry.configName,
          transport: 'http',
          url: entry.server.url,
          headers: isAtRestCredentialTransportSafe(entry.server.url)
            ? (entry.server.headers ?? {})
            : {}
        }
      })
    }
  }
  if (
    input.readOnly ||
    input.mcpConfigRefused ||
    input.hostMcpAccess?.allowed === false ||
    isMcpAgentBlocked('claude')
  ) {
    return targets
  }
  const folder = (input.hostListFolder ?? mcpHostListFolder)()
  const workspaceKey = input.hostMcpAccess
    ? input.hostMcpAccess.workspaceKey
    : mcpServerWorkspaceKeyOf(input.record.location.workspaceId)
  const { entries } = await mcpServerEntriesForLaunch('claude', { key: workspaceKey }, folder)
  let creds: BotToolCredentialsReader | undefined
  for (const { server } of entries) {
    if (
      ownTaken.has(server.name) ||
      !('url' in server) ||
      !MCP_SKILL_SERVER_NAME.test(server.name)
    ) {
      continue
    }
    if (!server.credential) {
      if (!isHttpOrHttpsUrl(server.url)) {
        continue
      }
      targets.push({
        kind: 'http',
        server: {
          name: server.name,
          transport: 'http',
          url: server.url,
          headers: isAtRestCredentialTransportSafe(server.url) ? (server.headers ?? {}) : {}
        }
      })
      continue
    }
    try {
      creds ??= await readBotToolCredentialsReader(folder)
      const oauth = creds.oauth(server.credential)
      if (oauth) {
        if (botToolSignInStatusOf(oauth)?.state !== 'signed-in') {
          targets.push({ kind: 'needs-auth', name: server.name })
        }
        // Signed-in OAuth servers refresh tokens through the live relay; avoid false 401 notices at rest.
        continue
      }
      const saved = creds.credential(server.credential)
      if (saved && !saved.source && isAtRestCredentialTransportSafe(saved.url)) {
        targets.push({
          kind: 'http',
          server: { name: server.name, transport: 'http', url: saved.url, headers: saved.headers }
        })
      }
    } catch {
      // Unreadable credential store skips only this server.
    }
  }
  return targets
}

async function fileStamp(path: string): Promise<string> {
  try {
    const info = await stat(path)
    return `${info.mtimeMs}:${info.size}`
  } catch (error) {
    return isDefinitiveAbsence(error) ? 'none' : 'err'
  }
}

export async function claudeAtRestMcpStamp(
  record: AgentSessionRecord,
  cwd: string,
  hostListFolder: () => string = mcpHostListFolder,
  hostMcpAccess?: ClaudeAtRestHostMcpAccess
): Promise<string> {
  const folder = hostListFolder()
  const env = agentAccountHomeEnv('claude', record.accountHome, process.env)
  const globalFile = await resolveClaudeGlobalConfigFilePath(env)
  const accountSettingsDir =
    env.CLAUDE_CONFIG_DIR?.trim() ||
    readUserClaudeConfigDir(env, process.platform) ||
    join(homedir(), '.claude')
  const [hostFile, projectFile, userFile, localSettingsFile, accountSettingsFile] =
    await Promise.all([
      fileStamp(botToolsPath(folder)),
      fileStamp(join(cwd, '.mcp.json')),
      fileStamp(globalFile),
      fileStamp(join(cwd, '.claude', 'settings.local.json')),
      fileStamp(join(accountSettingsDir, 'settings.json'))
    ])
  return JSON.stringify([
    isMcpAgentBlocked('claude'),
    botToolsEpoch(folder),
    hostFile,
    projectFile,
    userFile,
    localSettingsFile,
    accountSettingsFile,
    hostMcpAccess?.allowed ?? null,
    hostMcpAccess?.workspaceKey ?? null
  ])
}
