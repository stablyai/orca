import { readFile, realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { parse as parseJsonc, type ParseError } from 'jsonc-parser'
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import { isClaudeWorkspaceTrusted } from '../../claude/configuration/claude-folder-trust-read'
import { resolveLocalClaudeTrustConfigAsync } from '../../claude/configuration/claude-folder-trust-file-async'
import { isPlainObject } from '../../agent-hooks/installation/configuration/hooks-json-read'
import { qwenTrustConfigDir } from '../../qwen-code/qwen-config-dir'
import { SHORT_AGENT_TRUST_WRITE_DEADLINE_MS } from './agent-trust-write-deadline'
import { localHomePaths, type AgentTrustLaunchContext } from './agent-workspace-trust'
import {
  applyWorkspaceTrustOnThisHost,
  launchedAgentHome,
  type WorkspaceTrustHost
} from './execution-host-workspace-trust'

/** The agents with a trust writer here, in the order a log line names them. */
const INHERITING_AGENTS = ['claude', 'qoder', 'qwen-code'] as const
type InheritingAgent = (typeof INHERITING_AGENTS)[number]

/** Read a plain-JSON object, or null when the file is missing, unreadable or not an object. */
async function readPlainJsonObject(path: string): Promise<Record<string, unknown> | null> {
  let raw: string
  try {
    raw = await readFile(path, 'utf8')
  } catch {
    return null
  }
  // JSON.parse rejects a decoded UTF-8 BOM.
  const content = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw
  try {
    const parsed: unknown = JSON.parse(content)
    return isPlainObject(parsed) ? parsed : null
  } catch {
    return null
  }
}

/** Read a JSONC object like Qwen's settings.json, or null when absent, unreadable or invalid. */
async function readJsoncObject(path: string): Promise<Record<string, unknown> | null> {
  let text: string
  try {
    text = (await readFile(path, 'utf8')).replace(/^\uFEFF/, '')
  } catch {
    return null
  }
  const errors: ParseError[] = []
  const config: unknown = parseJsonc(text, errors)
  return errors.length === 0 && isPlainObject(config) ? config : null
}

/** Whether a permissions.trustDirectories list names this folder by its realpath or resolved spelling. */
async function hasTrustDirectory(
  config: Record<string, unknown>,
  workspacePath: string
): Promise<boolean> {
  const permissions = config.permissions
  if (!isPlainObject(permissions) || !Array.isArray(permissions.trustDirectories)) {
    return false
  }
  const spellings = new Set([resolve(workspacePath)])
  try {
    spellings.add(await realpath(workspacePath))
  } catch {
    // Missing paths retain their supplied spelling.
  }
  return permissions.trustDirectories.some(
    (entry) => typeof entry === 'string' && spellings.has(entry)
  )
}

async function isQoderWorkspaceTrusted(workspacePath: string, home: string): Promise<boolean> {
  const config = await readPlainJsonObject(join(home, '.qoder', 'settings.json'))
  return config !== null && (await hasTrustDirectory(config, workspacePath))
}

async function isQwenWorkspaceTrusted(
  workspacePath: string,
  env: Record<string, string | undefined>,
  home: string
): Promise<boolean> {
  const config = await readJsoncObject(join(qwenTrustConfigDir(env, home), 'settings.json'))
  return config !== null && (await hasTrustDirectory(config, workspacePath))
}

/** Each reads the config and key forms its own writer uses, so "trusted" means what the agent will see. */
const MAIN_CHECKOUT_TRUSTED: Record<
  InheritingAgent,
  (path: string, host: WorkspaceTrustHost) => Promise<boolean>
> = {
  claude: async (path, host) => {
    const target = await host.claudeConfig()
    return target ? isClaudeWorkspaceTrusted(target, path) : false
  },
  qoder: (path, host) => isQoderWorkspaceTrusted(path, host.agentHome),
  'qwen-code': (path, host) => isQwenWorkspaceTrusted(path, host.agentEnv ?? {}, host.agentHome)
}

/** A create has no launch env or account preparation, so this is the agent's default home and config. */
function createdWorktreeTrustHost(worktreePath: string): WorkspaceTrustHost {
  const context: AgentTrustLaunchContext = {
    env: process.env,
    claudeAuth: null,
    wslDistro: null,
    connectionId: null
  }
  return {
    homes: localHomePaths(worktreePath, context),
    agentHome: launchedAgentHome(context.env),
    claudeConfig: () =>
      resolveLocalClaudeTrustConfigAsync({
        workspacePath: worktreePath,
        env: context.env ?? {},
        claudeAuth: context.claudeAuth,
        wslDistro: context.wslDistro
      }),
    codexConfigFiles: () => [],
    agentEnv: context.env,
    deadlineMs: SHORT_AGENT_TRUST_WRITE_DEADLINE_MS
  }
}

/** WSL agents read trust in the guest, which only a launch with its auth preparation can locate. */
function wslSkipReason(args: { worktreePath: string; wslDistro?: string }): string | null {
  const distro = args.wslDistro ?? parseWslUncPath(args.worktreePath)?.distro
  return distro
    ? `its agents run inside WSL distro ${distro}, whose trust this setting cannot write`
    : null
}

async function carryMainCheckoutTrust(args: {
  worktreePath: string
  mainCheckoutPath: string
}): Promise<void> {
  const { worktreePath, mainCheckoutPath } = args
  const host = createdWorktreeTrustHost(worktreePath)
  const trusted: string[] = []
  const skipped: string[] = []
  for (const agent of INHERITING_AGENTS) {
    if (!(await MAIN_CHECKOUT_TRUSTED[agent](mainCheckoutPath, host))) {
      skipped.push(`${agent} (the main checkout is not trusted for it)`)
      continue
    }
    await applyWorkspaceTrustOnThisHost(agent, worktreePath, () => host)
    // Report what the agent's store now says; a failed or late write must not read as trusted.
    if (await MAIN_CHECKOUT_TRUSTED[agent](worktreePath, host)) {
      trusted.push(agent)
    } else {
      skipped.push(`${agent} (its trust could not be written)`)
    }
  }
  console.info(
    `[worktree-trust] ${worktreePath}: ${
      trusted.length > 0
        ? `now trusted like ${mainCheckoutPath} for ${trusted.join(', ')}`
        : `no agent trust carried over from ${mainCheckoutPath}`
    }${skipped.length > 0 ? `; skipped ${skipped.join(', ')}` : ''}`
  )
}

/**
 * Carry the main checkout's folder trust to a worktree Orca just created on this host.
 * An agent whose main checkout is not trusted for it, or whose write fails, still asks.
 */
export async function inheritMainCheckoutTrustForCreatedWorktree(args: {
  enabled: boolean
  worktreePath: string
  mainCheckoutPath: string
  /** The distro whose WSL Git created the worktree, when the project runs in WSL. */
  wslDistro?: string
}): Promise<void> {
  if (!args.enabled) {
    return
  }
  const wslReason = wslSkipReason(args)
  if (wslReason) {
    console.info(
      `[worktree-trust] ${args.worktreePath}: skipped ${INHERITING_AGENTS.join(', ')} (${wslReason})`
    )
    return
  }
  try {
    await carryMainCheckoutTrust(args)
  } catch (error) {
    // The worktree must still open; its agents ask instead.
    console.warn(
      `[worktree-trust] ${args.worktreePath}: could not carry over trust from ${args.mainCheckoutPath}`,
      error
    )
  }
}
