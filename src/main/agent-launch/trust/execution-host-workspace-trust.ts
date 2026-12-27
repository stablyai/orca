import { readTrustDirectoryId } from './workspace-trust-directory'
import { realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { readEnvironmentVariable } from '../../../shared/shell/launch/environment-overlay'
import { markQoderWorkspaceTrusted } from '../../qoder/workspace-trust'
import { markQwenWorkspaceTrusted } from '../../qwen-code/workspace-trust'
import {
  markFreehandWorkspaceTrusted,
  resolveFreehandTrustRoot
} from '../../freehand/workspace-trust'
import {
  type AgentTrustPreset,
  markAntigravityWorkspaceTrusted,
  markCodexProjectTrusted,
  markCopilotFolderTrusted,
  markCursorWorkspaceTrusted,
  markKimiWorkspaceTrusted
} from './agent-trust-presets'
import { awaitAgentTrustWriteWithinDeadline } from './agent-trust-write-deadline'
import { getAntigravityTrustLedgerPath } from './antigravity-workspace-trust-ownership'
import { runExclusivelyForCodexTrustConfig } from '../../codex/trust/toml/codex-trust-config-mutation-queue'
import {
  type ClaudeTrustConfigTarget,
  grantClaudeWorkspaceTrust
} from '../../claude/configuration/claude-folder-trust-file'
import { resolveClaudeGitTrustRoot } from '../../claude/configuration/claude-git-trust-root'
import { isTooBroadToPreTrust } from '../../../shared/agent-launch/permissions/workspace-pretrust-scope'

/** Resolve trust on the agent’s execution host, including WSL guests and SSH relays. */
export type WorkspaceTrustHost = {
  /** Homes the agent may read trust under; with none known, an agent that inherits trust writes nothing. */
  homes: readonly (string | null | undefined)[]
  /** The home the launched agent resolves `~` to, where the per-user trust files live. */
  agentHome: string
  /** The config Claude reads on this host, or null when this host cannot tell. */
  claudeConfig: () => ClaudeTrustConfigTarget | null | Promise<ClaudeTrustConfigTarget | null>
  /** The config.toml the launched Codex reads, then the ~/.codex one it mirrors. */
  codexConfigFiles: () => readonly string[]
  /** The workspace as a WSL agent sees it, when it differs from the host path. */
  guestWorkspacePath?: string
  /** KIMI_CODE_HOME for the launched Kimi; unset means `<agentHome>/.kimi-code`. */
  kimiHome?: string
  /** The launched agent's env, for agents whose config root an env var moves (Copilot, Qoder, Qwen). */
  agentEnv?: Record<string, string | undefined>
  deadlineMs: number
}

/** The home an agent launched with `launchEnv` on this host resolves `~` to. */
export function launchedAgentHome(
  launchEnv: Record<string, string | undefined> | undefined
): string {
  return (
    readEnvironmentVariable(
      launchEnv ?? {},
      process.platform === 'win32' ? 'USERPROFILE' : 'HOME',
      process.platform
    ) || homedir()
  )
}

/** Never prewrite home/root trust for agents whose trust lookup includes descendants. */
export const AGENT_TRUST_INHERITS_FROM_A_HOME: Record<AgentTrustPreset, boolean> = {
  claude: true,
  codex: false,
  cursor: false,
  copilot: true,
  qoder: true,
  'qoder-cn': true,
  'qwen-code': true,
  antigravity: false,
  kimi: false,
  freehand: false
}

/** Exact-folder agents that load project config (Kimi: MCP servers, freehand: AGENTS.md) from a trusted home or root. */
const AGENT_TRUST_UNSAFE_AT_A_HOME: ReadonlySet<AgentTrustPreset> = new Set(['kimi', 'freehand'])

/** Trust these agents’ starting folders; a workspace ancestor may not be a valid trust key. */
export const AGENT_TRUST_KEYED_BY_START_FOLDER: Record<AgentTrustPreset, boolean> = {
  claude: false,
  codex: true,
  cursor: false,
  copilot: false,
  qoder: false,
  'qoder-cn': false,
  'qwen-code': false,
  antigravity: false,
  kimi: true,
  freehand: true
}

// Claude stores resolved paths; resolve also collapses .. when realpath fails.
async function withResolvedFormAsync(path: string): Promise<string[]> {
  try {
    return [path, resolve(path), await realpath(path)]
  } catch {
    return [path, resolve(path)]
  }
}

/** Compare raw and resolved forms because writers store realpaths. */
async function wouldTrustAHomeAsync(
  storedPath: string,
  homes: readonly string[]
): Promise<boolean> {
  const [storedForms, ...homeFormLists] = await Promise.all([
    withResolvedFormAsync(storedPath),
    ...homes.map(withResolvedFormAsync)
  ])
  const homeForms = homeFormLists.flat()
  return storedForms.some((form) => isTooBroadToPreTrust(form, homeForms))
}

async function writePreset(
  preset: AgentTrustPreset,
  storedPath: string,
  host: WorkspaceTrustHost,
  homes: readonly string[]
): Promise<void> {
  switch (preset) {
    case 'claude': {
      const target = await host.claudeConfig()
      if (target) {
        const gitRoot = await resolveClaudeGitTrustRoot(storedPath)
        const extraPaths =
          gitRoot && gitRoot !== storedPath && !(await wouldTrustAHomeAsync(gitRoot, homes))
            ? [gitRoot]
            : []
        await grantClaudeWorkspaceTrust(target, storedPath, extraPaths)
      }
      return
    }
    case 'codex': {
      const directoryId = await readTrustDirectoryId(storedPath)
      if (directoryId) {
        await markCodexProjectTrusted(storedPath, host.codexConfigFiles(), directoryId)
      }
      return
    }
    case 'cursor':
      return markCursorWorkspaceTrusted(storedPath, host.agentHome)
    case 'copilot':
      return markCopilotFolderTrusted(storedPath, host.agentHome, host.agentEnv)
    case 'qoder-cn':
      return markQoderWorkspaceTrusted(storedPath, host.agentEnv ?? {}, host.agentHome, '.qoder-cn')
    case 'qoder':
      return markQoderWorkspaceTrusted(storedPath, host.agentEnv ?? {}, host.agentHome, '.qoder')
    case 'qwen-code':
      return markQwenWorkspaceTrusted(storedPath, host.agentEnv ?? {}, host.agentHome)
    case 'antigravity': {
      const directoryId = await readTrustDirectoryId(storedPath)
      if (!directoryId) {
        return
      }
      return runExclusivelyForCodexTrustConfig(getAntigravityTrustLedgerPath(), async () => {
        if ((await readTrustDirectoryId(storedPath)) === directoryId) {
          markAntigravityWorkspaceTrusted(storedPath, host.agentHome, host.guestWorkspacePath)
        }
      })
    }
    case 'kimi':
      return markKimiWorkspaceTrusted(
        storedPath,
        host.kimiHome || join(host.agentHome, '.kimi-code')
      )
    case 'freehand': {
      const override = readEnvironmentVariable(host.agentEnv ?? {}, 'FREEHAND_HOME')?.trim()
      // freehand resolves a relative FREEHAND_HOME against its launch folder.
      const freehandHome = override
        ? isAbsolute(override)
          ? override
          : resolve(storedPath, override)
        : join(host.agentHome, '.freehand')
      const trustRoot = await resolveFreehandTrustRoot(storedPath)
      // The launch folder passed the guard; its repository root can still be a home or root folder.
      if (await wouldTrustAHomeAsync(trustRoot, homes)) {
        return
      }
      // Terminal path: a skipped grant is fine, freehand shows its own trust prompt there.
      await markFreehandWorkspaceTrusted(freehandHome, trustRoot)
    }
  }
}

/** Reject inherited home trust; failures and deadline misses leave the agent to ask. */
export async function applyWorkspaceTrustOnThisHost(
  preset: AgentTrustPreset,
  workspacePath: string,
  describeHost: () => WorkspaceTrustHost
): Promise<void> {
  try {
    const host = describeHost()
    const homes = host.homes.filter((home): home is string => Boolean(home))
    if (
      (AGENT_TRUST_INHERITS_FROM_A_HOME[preset] || AGENT_TRUST_UNSAFE_AT_A_HOME.has(preset)) &&
      (homes.length === 0 || (await wouldTrustAHomeAsync(workspacePath, homes)))
    ) {
      return
    }
    await awaitAgentTrustWriteWithinDeadline(writePreset(preset, workspacePath, host, homes), {
      preset,
      workspacePath,
      deadlineMs: host.deadlineMs
    })
  } catch (error) {
    console.warn(
      `[agent-trust] ${preset} trust for ${workspacePath} failed; the agent will ask`,
      error
    )
  }
}
