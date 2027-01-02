import type { AtRestCommandDemand } from '../../native-chat/agent-session-wire/options/at-rest-command-demand'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { PrioritySemaphore } from '#shared/concurrency/priority-semaphore'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import {
  isLegacyAgentSessionAccountHome,
  requireLegacyAgentSessionAccountHome,
  type AgentSessionAccountHome
} from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentSessionSlashCommand } from '#shared/agent-session/agent-session-wire'
import { structuredSlashCommands } from '#shared/agent-session/view/structured-agent-session-slash-menu'
import type { discoverSkills } from '../../skills/discovery/skill-native-discovery'
import { scanClaudeCommandFolders } from './claude-command-folder-scan'
import { supportsClaudeStructuredLocation } from '../structured/launch/claude-structured-location-support'
import type { ClaudeCommandCatalogProbe } from './claude-command-catalog-probe'
import type { ClaudeCliLaunch } from '../cli-capabilities/claude-cli-flag-support'
import {
  AtRestCommandCatalog,
  type AtRestCommandScan
} from '../../native-chat/agent-session-wire/options/at-rest-command-catalog'
import { join } from 'node:path'
import { nativeChatSkillsForAgent } from '#shared/native-chat/input/commands/native-chat-skill-visibility'
import { getNativeChatAgentProfile } from '#shared/native-chat/input/commands/native-chat-agent-profiles'
import { nativeChatPickerScannedSkills } from '#shared/native-chat/input/composer/native-chat-composer-autocomplete'

// Older clients eagerly discover commands; retain their bounded admission.
const MAX_PROBES_RUNNING = 2

export type ClaudeAtRestCommandsDeps = {
  resolveWorkspacePath: (workspaceId: string) => Promise<string>
  /** A resting chat's next start follows the selected account, not the one it was created on. */
  resolveAccountHome?: () => Promise<AgentSessionAccountHome>
  probe?: ClaudeCommandCatalogProbe
  /** The chat's discovery flags (`claudeDiscoveryArgs`) for the CLI the probe runs. */
  discovery?: (record: AgentSessionRecord, launch: ClaudeCliLaunch) => Promise<readonly string[]>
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
      scan: (record, cwd, isCurrent, _generation, signal, admitted, demand, _stale, listedEarly) =>
        scanClaudeAtRest(
          deps,
          probes,
          record,
          cwd,
          isCurrent,
          signal,
          admitted,
          demand,
          listedEarly
        ),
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
  demand: AtRestCommandDemand,
  listedEarly: (commands: AgentSessionSlashCommand[]) => void
): Promise<AtRestCommandScan> {
  const account = requireLegacyAgentSessionAccountHome(record.accountHome).path
  const { discovery } = deps
  if (deps.probe) {
    const release = await demand.acquire(probes, signal)
    try {
      if (!isCurrent()) {
        return { commands: undefined, fromAgent: false }
      }
      admitted()
      const probed = await deps.probe({
        cwd,
        accountHomePath: account,
        isCurrent,
        signal,
        // Older clients list every chat they show; only an opened menu needs the prompts.
        mayContactMcpServers: () => demand.independent,
        listedEarly,
        ...(discovery ? { discovery: (launch: ClaudeCliLaunch) => discovery(record, launch) } : {})
      })
      // The probe uses --setting-sources=user so untrusted repo settings never run; merge workspace commands and skills statically.
      const [workspaceCommands, discovered] = await Promise.all([
        scanClaudeCommandFolders([join(cwd, '.claude', 'commands')], signal).catch(() => []),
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
        })().catch(() => ({ skills: [], sources: [] }))
      ])
      const workspaceSkills = nativeChatPickerScannedSkills(
        getNativeChatAgentProfile('claude'),
        nativeChatSkillsForAgent('claude', discovered)
      ).map((skill): AgentSessionSlashCommand => ({
        name: skill.name,
        kind: 'skill',
        ...(skill.description ? { description: skill.description } : {})
      }))
      const seen = new Set(probed.map((command) => command.name))
      const extras: AgentSessionSlashCommand[] = []
      for (const item of [...workspaceCommands, ...workspaceSkills]) {
        if (!seen.has(item.name)) {
          seen.add(item.name)
          extras.push(item)
        }
      }
      return {
        commands: [...probed, ...extras],
        fromAgent: true
      }
    } catch (error) {
      if (!isCurrent()) {
        return { commands: undefined, fromAgent: false }
      }
      console.warn('[claude] listing the at-rest `/` commands failed; reading folders:', error)
    } finally {
      release()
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
  // The default ~/.claude/skills beside a relocated account home is for agents that borrow it.
  const skills = nativeChatPickerScannedSkills(
    getNativeChatAgentProfile('claude'),
    nativeChatSkillsForAgent('claude', discovered)
  ).map((skill): AgentSessionSlashCommand => ({
    name: skill.name,
    kind: 'skill',
    ...(skill.description ? { description: skill.description } : {})
  }))
  return {
    commands: [...builtIn, ...custom.filter((command) => !names.has(command.name)), ...skills],
    fromAgent: false
  }
}
