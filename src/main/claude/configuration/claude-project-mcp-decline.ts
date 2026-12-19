import { readFile, realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { TuiAgent } from '../../../shared/agent-launch/catalog/tui-agent'
import { withDeclinedProjectMcpServers } from '../../../shared/agent-launch/startup/claude-project-mcp-decline-args'
import type { AgentStartupShell } from '../../../shared/agent-launch/startup/tui-agent-startup-shell'
import { parseJsonWithoutByteOrderMark } from '../../../shared/text/byte-order-mark'
import { launchedAgentHome } from '../../agent-launch/trust/execution-host-workspace-trust'
import { claudeGlobalConfigFile } from '../../mcp-servers/agent-configs/agent-mcp-config-locations'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { toClaudeTrustKey, type ClaudeTrustPathStyle } from './claude-folder-trust-file'
import { isWslUncPath } from '../../../shared/file-access/wsl-paths'
import { isRecord } from '../../../shared/orcad-migration/orcad-migration-manifest-fields'

type JsonObject = Record<string, unknown>

/**
 * No one answers an orchestration launch's "New MCP server found in this project" prompt, so the
 * agent would never take its brief. Declines, for this launch only, each .mcp.json server that no
 * settings Claude reads here have decided on; nothing is enabled and no file is written.
 */
export async function declineUndecidedProjectMcpServers<
  I extends {
    agent: TuiAgent
    agentArgs: string | null
    platform: NodeJS.Platform
    shell: AgentStartupShell | undefined
    agentEnv: Record<string, string>
    isRemote: boolean
  }
>(
  inputs: I,
  launch: {
    launchSource: string | undefined
    /** Where the agent starts, on this machine. */
    projectDir: string
    /** projectDir is the checkout a worktree not made yet comes from: its .mcp.json is read at the
     *  base the worktree checks out, and its folder's own choices are not the new folder's. */
    newWorktree?: { baseRef: string | undefined }
    /** The launch's env before the plan's own (account and host routing). */
    env: Readonly<Record<string, string | undefined>> | undefined
  }
): Promise<I> {
  // An SSH or WSL workspace's Claude home is on its host, out of reach here.
  if (
    inputs.isRemote ||
    isWslUncPath(launch.projectDir) ||
    launch.launchSource !== 'orchestration' ||
    (inputs.agent !== 'claude' && inputs.agent !== 'claude-agent-teams')
  ) {
    return inputs
  }
  try {
    const env = { ...process.env, ...launch.env, ...inputs.agentEnv }
    const servers = await undecidedProjectMcpServers(launch.projectDir, env, launch.newWorktree)
    const declined = withDeclinedProjectMcpServers(inputs, servers)
    if (declined === inputs && servers.length > 0) {
      console.warn(
        `[agent-launch] this launch's --settings names a file, so Claude may ask about project MCP servers: ${servers.join(', ')}`
      )
    }
    return declined
  } catch (error) {
    console.warn('[agent-launch] could not read project MCP decisions', error)
    return inputs
  }
}

async function undecidedProjectMcpServers(
  projectDir: string,
  env: NodeJS.ProcessEnv,
  newWorktree: { baseRef: string | undefined } | undefined
): Promise<string[]> {
  const mcpJson = asObject(
    newWorktree?.baseRef
      ? await readMcpJsonAt(projectDir, newWorktree.baseRef)
      : await readJson(join(projectDir, '.mcp.json'))
  )
  const names = Object.keys(asObject(mcpJson?.mcpServers) ?? {})
  if (names.length === 0) {
    return []
  }
  const homeDir = launchedAgentHome(env)
  const configDir = env.CLAUDE_CONFIG_DIR?.trim() || undefined
  const sources = [
    asObject(await readJson(join(projectDir, '.claude', 'settings.json'))),
    asObject(await readJson(join(configDir ?? join(homeDir, '.claude'), 'settings.json'))),
    ...(newWorktree ? [] : await folderChoices(projectDir, homeDir, configDir, env))
  ]
  if (sources.some((source) => source?.enableAllProjectMcpServers === true)) {
    return []
  }
  const decided = new Set(
    sources.flatMap((source) => [
      ...stringList(source?.enabledMcpjsonServers),
      ...stringList(source?.disabledMcpjsonServers)
    ])
  )
  return names.filter((name) => !decided.has(name))
}

/** The choices Claude keeps for this one folder. */
async function folderChoices(
  projectDir: string,
  homeDir: string,
  configDir: string | undefined,
  env: NodeJS.ProcessEnv
): Promise<(JsonObject | null)[]> {
  const globalConfigFile = await claudeGlobalConfigFile(
    { homeDir, env, platform: process.platform },
    configDir
  )
  const projects = asObject(asObject(await readJson(globalConfigFile))?.projects)
  const style = process.platform === 'win32' ? 'win32' : 'posix'
  return [
    asObject(await readJson(join(projectDir, '.claude', 'settings.local.json'))),
    ...(await claudeTrustKeysForHostPathAsync(projectDir, style)).map((key) =>
      asObject(projects?.[key])
    )
  ]
}

/** The .mcp.json a new worktree will have; the checkout's own when git cannot show it. */
async function readMcpJsonAt(projectDir: string, baseRef: string): Promise<unknown> {
  try {
    const out = await gitExecFileAsync(['show', '--end-of-options', `${baseRef}:.mcp.json`], {
      cwd: projectDir
    })
    return parseJsonWithoutByteOrderMark(String(out.stdout))
  } catch {
    return readJson(join(projectDir, '.mcp.json'))
  }
}

async function readJson(path: string): Promise<unknown> {
  const text = await readFile(path, 'utf8').catch(() => null)
  if (text === null) {
    return null
  }
  try {
    return parseJsonWithoutByteOrderMark(text)
  } catch {
    return null
  }
}

function asObject(value: unknown): JsonObject | null {
  return isRecord(value) ? value : null
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item) => typeof item === 'string') : []
}

/** The resolved and real forms of the path. */
async function claudeTrustKeysForHostPathAsync(
  workspacePath: string,
  keyStyle: ClaudeTrustPathStyle
): Promise<string[]> {
  const real = await realpath(workspacePath).catch(() => null)
  const forms = [resolve(workspacePath), ...(real ? [real] : [])]
  return [...new Set(forms.map((form) => toClaudeTrustKey(form, keyStyle)))]
}
