import type { AtRestCommandDemand } from '../../native-chat/agent-session-wire/options/at-rest-command-demand'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import { PrioritySemaphore } from '../../../shared/concurrency/priority-semaphore'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import {
  isLegacyAgentSessionAccountHome,
  requireLegacyAgentSessionAccountHome,
  type AgentSessionAccountHome
} from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentSessionSlashCommand } from '../../../shared/agent-session/agent-session-wire'
import { structuredSlashCommands } from '../../../shared/agent-session/view/structured-agent-session-slash-menu'
import type { discoverSkills } from '../../skills/discovery/skill-native-discovery'
import { scanClaudeCommandFolders } from './claude-command-folder-scan'
import { supportsClaudeStructuredLocation } from '../structured/launch/claude-structured-location-support'
import type { ClaudeCommandCatalogProbe } from './claude-command-catalog-probe'
import type { ClaudeCliLaunch } from '../cli-capabilities/claude-cli-flag-support'
import { mergeClaudeMcpSkillRows } from '../structured/mcp-skills/claude-mcp-skills'
import {
  claudeAtRestMcpStamp,
  discoverClaudeAtRestMcpSkills,
  type ClaudeAtRestMcpSkillsDeps
} from './claude-at-rest-mcp-skills'
import {
  AtRestCommandCatalog,
  type AtRestCommandScan
} from '../../native-chat/agent-session-wire/options/at-rest-command-catalog'
import { join } from 'node:path'
import { isNativeChatSkillForAgent } from '../../../shared/native-chat/input/commands/native-chat-skill-visibility'

// Older clients eagerly discover commands; retain their bounded admission.
const MAX_PROBES_RUNNING = 2

export type ClaudeAtRestCommandsDeps = {
  resolveWorkspacePath: (workspaceId: string) => Promise<string>
  /** A resting chat's next start follows the selected account, not the one it was created on. */
  resolveAccountHome?: () => Promise<AgentSessionAccountHome>
  probe?: ClaudeCommandCatalogProbe
  /** The chat's discovery flags (`claudeDiscoveryArgs`) for the CLI the probe runs. */
  discovery?: (record: AgentSessionRecord, launch: ClaudeCliLaunch) => Promise<readonly string[]>
  mcpSkills?: ClaudeAtRestMcpSkillsDeps
  now?: () => number
  discover?: typeof discoverSkills
}

/** Probe Claude for at-rest commands; fall back to account/workspace command folders and skills. */
export class ClaudeAtRestCommandCatalog extends AtRestCommandCatalog {
  constructor(deps: ClaudeAtRestCommandsDeps) {
    const probes = new PrioritySemaphore(MAX_PROBES_RUNNING)
    super({
      label: 'claude',
      accepts: (record) =>
        record.provider === 'claude' &&
        supportsClaudeStructuredLocation(record.location) &&
        isLegacyAgentSessionAccountHome(record.accountHome),
      resolveWorkspacePath: deps.resolveWorkspacePath,
      ...(deps.resolveAccountHome ? { resolveAccountHome: deps.resolveAccountHome } : {}),
      ...(deps.mcpSkills?.readOnlySession || deps.mcpSkills?.hostMcpAccess
        ? {
            cacheScope: (record) => {
              const readOnly = deps.mcpSkills?.readOnlySession?.(record.sessionId) === true
              const hostAccess = deps.mcpSkills?.hostMcpAccess?.(record)
              return JSON.stringify([
                readOnly,
                hostAccess?.allowed ?? null,
                hostAccess?.workspaceKey ?? null
              ])
            }
          }
        : {}),
      ...(deps.probe || deps.mcpSkills
        ? {
            stamp: (record, cwd) =>
              claudeAtRestMcpStamp(
                record,
                cwd,
                deps.mcpSkills?.hostListFolder,
                deps.mcpSkills?.hostMcpAccess?.(record)
              )
          }
        : {}),
      scan: (record, cwd, isCurrent, _generation, signal, admitted, demand) =>
        scanClaudeAtRest(deps, probes, record, cwd, isCurrent, signal, admitted, demand),
      ...(deps.now ? { now: deps.now } : {})
    })
  }
}

async function scanClaudeAtRest(
  deps: ClaudeAtRestCommandsDeps,
  probes: PrioritySemaphore,
  record: AgentSessionRecord,
  cwd: string,
  isCurrent: () => boolean,
  signal: AbortSignal,
  admitted: () => void,
  demand: AtRestCommandDemand
): Promise<AtRestCommandScan> {
  const account = requireLegacyAgentSessionAccountHome(record.accountHome).path
  const { discovery } = deps
  if (deps.probe) {
    const release = await demand.acquire(probes, signal)
    let probed: Awaited<ReturnType<ClaudeCommandCatalogProbe>> | undefined
    try {
      if (!isCurrent()) {
        return { commands: undefined, fromAgent: false }
      }
      admitted()
      probed = await deps.probe({
        cwd,
        accountHomePath: account,
        isCurrent,
        signal,
        ...(discovery ? { discovery: (launch: ClaudeCliLaunch) => discovery(record, launch) } : {})
      })
    } catch (error) {
      if (!isCurrent()) {
        return { commands: undefined, fromAgent: false }
      }
      console.warn('[claude] listing the at-rest `/` commands failed; reading folders:', error)
    } finally {
      release()
    }
    if (probed !== undefined) {
      const baseCommands = Array.isArray(probed) ? probed : probed.commands
      const mcpPolicy = Array.isArray(probed) ? undefined : probed.mcpPolicy
      if (mcpPolicy && isCurrent()) {
        // Only contact configured HTTP MCP servers on explicit `/` demand; passive reads rescan once demanded.
        if (!demand.independent) {
          return { commands: baseCommands, fromAgent: true, needsExplicitRescan: true }
        }
        try {
          const mcpResult = await discoverClaudeAtRestMcpSkills({
            record,
            cwd,
            accountHomePath: account,
            policyInputs: mcpPolicy,
            signal,
            deps: deps.mcpSkills
          })
          const mcpPending = mcpResult.pending
          return {
            commands: mergeClaudeMcpSkillRows(baseCommands, mcpResult.rows) ?? baseCommands,
            fromAgent: true,
            ...(mcpPending
              ? {
                  pending: {
                    done: mcpPending.done,
                    onUpdate: (publish) =>
                      mcpPending.onUpdate((rows) =>
                        publish(mergeClaudeMcpSkillRows(baseCommands, rows) ?? baseCommands)
                      ),
                    cancel: mcpPending.cancel
                  }
                }
              : {})
          }
        } catch (error) {
          if (signal.aborted || !isCurrent()) {
            return { commands: undefined, fromAgent: false }
          }
          console.warn('[claude] listing at-rest MCP skills failed:', error)
        }
      }
      return { commands: baseCommands, fromAgent: true }
    }
  }
  if (!isCurrent()) {
    return { commands: undefined, fromAgent: false }
  }
  admitted()
  const [custom, discovered] = await waitForPromiseWithSignal(
    Promise.all([
      scanClaudeCommandFolders(
        [join(cwd, '.claude', 'commands'), join(account, 'commands')],
        signal
      ),
      (async () => {
        const discover =
          deps.discover ??
          (await import('../../skills/discovery/skill-native-discovery')).discoverSkills
        return discover({
          signal,
          repos: [],
          cwd,
          providerRootOverrides: { claude: join(account, 'skills') }
        })
      })()
    ]),
    signal
  )
  // Older clients lack structuredSessionSlashCommands, so retain host built-ins in this list.
  const builtIn = structuredSlashCommands(['clear', 'compact'], 'claude').map(
    (command): AgentSessionSlashCommand => ({
      name: command.name,
      kind: 'command',
      ...(command.description ? { description: command.description } : {})
    })
  )
  const names = new Set(builtIn.map((command) => command.name))
  const skills = discovered.skills
    // The default ~/.claude/skills beside a relocated account home is for agents that borrow it.
    .filter((skill) => isNativeChatSkillForAgent('claude', skill, discovered))
    .map((skill): AgentSessionSlashCommand => ({
      name: skill.name,
      kind: 'skill',
      ...(skill.description ? { description: skill.description } : {})
    }))
  return {
    commands: [...builtIn, ...custom.filter((command) => !names.has(command.name)), ...skills],
    fromAgent: false
  }
}
