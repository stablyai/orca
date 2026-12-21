import { stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import {
  isWindowsAbsolutePathLike,
  normalizeRuntimePathForComparison
} from '../../../shared/file-access/cross-platform-path'
import { mcpServerWorkspaceKeyOf } from '../../../shared/mcp-servers/mcp-servers'
import {
  botToolCredentialsReader,
  type BotToolCredentialsReader
} from '../../bots/bot-tool-credentials'
import { botToolsPath } from '../../bots/bot-tools-path'
import { botToolsEpoch } from '../../bots/bot-tools-revision'
import { botToolSignInStatusOf } from '../../bots/tool-oauth/bot-tool-oauth-tokens'
import { readUserClaudeConfigDir } from '../../claude-accounts/profiles/claude-profile-paths'
import { agentAccountHomeEnv } from '../../mcp-servers/agent-account-home-env'
import { claudeGlobalConfigFile } from '../../mcp-servers/agent-configs/agent-mcp-config-locations'
import {
  readAgentMcpServers,
  type AgentMcpConfigServer
} from '../../mcp-servers/agent-configs/agent-mcp-config-read'
import { agentOwnMcpConfig } from '../../mcp-servers/agent-own-mcp-server-names'
import { isMcpAgentBlocked } from '../../mcp-servers/mcp-agent-problems'
import { mcpHostListFolder } from '../../mcp-servers/mcp-host-list-folder'
import { mcpServerEntriesForLaunch } from '../../mcp-servers/mcp-host-list-launch'
import type { McpSkillsServer } from '../../mcp-skills/mcp-skills-client'
import { MCP_SKILL_SERVER_NAME } from '../structured/mcp-skills/claude-mcp-skills'

export type ClaudeAtRestMcpServerTarget =
  | { kind: 'http'; server: Extract<McpSkillsServer, { transport: 'http' }> }
  | { kind: 'needs-auth'; name: string }

const comparePathKey = (value: string): string =>
  normalizeRuntimePathForComparison(isWindowsAbsolutePathLike(value) ? value : resolve(value))

function claudeScopePriority(entry: AgentMcpConfigServer): number {
  if (entry.source.scope === 'user' && entry.source.projectPath) {
    return 3
  }
  return entry.source.scope === 'project' ? 2 : 1
}

export async function resolveClaudeAtRestHttpMcpServers(input: {
  record: AgentSessionRecord
  cwd: string
  accountHomePath: string
  env: NodeJS.ProcessEnv
  mcpConfigRefused: boolean
  strictMcpConfig?: boolean
  readOnly: boolean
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
    const winningOwn = new Map<string, AgentMcpConfigServer>()
    for (const entry of ownEntries) {
      if (!inFolder(entry.source.projectPath)) {
        continue
      }
      const existing = winningOwn.get(entry.configName)
      if (!existing || claudeScopePriority(entry) >= claudeScopePriority(existing)) {
        winningOwn.set(entry.configName, entry)
      }
    }
    for (const entry of winningOwn.values()) {
      if (
        entry.source.disabled ||
        ownConfig.folderDisabled.has(entry.configName) ||
        !('url' in entry.server) ||
        !MCP_SKILL_SERVER_NAME.test(entry.configName)
      ) {
        continue
      }
      targets.push({
        kind: 'http',
        server: {
          name: entry.configName,
          transport: 'http',
          url: entry.server.url,
          headers: entry.server.headers ?? {}
        }
      })
    }
  }
  if (input.readOnly || input.mcpConfigRefused || isMcpAgentBlocked('claude')) {
    return targets
  }
  const folder = (input.hostListFolder ?? mcpHostListFolder)()
  const { entries } = await mcpServerEntriesForLaunch(
    'claude',
    { key: mcpServerWorkspaceKeyOf(input.record.location.workspaceId) },
    folder
  )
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
      targets.push({
        kind: 'http',
        server: {
          name: server.name,
          transport: 'http',
          url: server.url,
          headers: server.headers ?? {}
        }
      })
      continue
    }
    try {
      creds ??= botToolCredentialsReader(folder)
      const oauth = creds.oauth(server.credential)
      if (oauth) {
        if (botToolSignInStatusOf(oauth)?.state !== 'signed-in') {
          targets.push({ kind: 'needs-auth', name: server.name })
        }
        // Signed-in OAuth servers refresh tokens through the live relay; avoid false 401 notices at rest.
        continue
      }
      const saved = creds.credential(server.credential)
      if (saved && !saved.source) {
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
  hostListFolder: () => string = mcpHostListFolder
): Promise<string> {
  const folder = hostListFolder()
  const env = agentAccountHomeEnv('claude', record.accountHome, process.env)
  const globalFile = await claudeGlobalConfigFile(
    { homeDir: homedir(), env, platform: process.platform, forLaunch: true },
    readUserClaudeConfigDir(env, process.platform)
  )
  const [hostFile, projectFile, userFile] = await Promise.all([
    fileStamp(botToolsPath(folder)),
    fileStamp(join(cwd, '.mcp.json')),
    fileStamp(globalFile)
  ])
  return JSON.stringify([
    isMcpAgentBlocked('claude'),
    botToolsEpoch(folder),
    hostFile,
    projectFile,
    userFile
  ])
}
