import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import type {
  AgentHookInstallStatus as Status,
  AgentHookTarget as Target
} from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { CLAUDE_AGENT_VIEW_PLUGIN } from '../../../shared/agent-hook-listener/providers/claude/view/claude-agent-view'
import type { AgentLaunchProfileSettings } from '../../../shared/agent-launch/choices/tui-agent-launch-defaults'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { ClaudeProfileHomesCache } from '../../claude-accounts/profiles/claude-profile-homes'
import { readUserClaudeConfigDirAsSet } from '../../claude-accounts/profiles/claude-profile-paths'
import { markerName, ownership } from '../../claude/agent-view/agent-view-binding-plan'
import { readClaudeAgentViewChord } from '../../claude/agent-view/agent-view-keybindings'
import { claudeHookService } from '../../claude/hook-service'
import { hookDefaultConfigDir } from '../../claude/hooks/hook-default-config-dir'
import { CLAUDE_HOOK_SETTINGS } from '../../claude/hooks/hook-settings'
import { expandLeadingHomePath } from '../../filesystem/home-path-expansion'
import { resolveLoginShellEnvironment } from '../../startup/shell-environment/login-shell-environment'
import { readHooksJson } from './configuration/hooks-json-read'
import * as reg from './managed-agent-hook-registry'
import { clearManagedAgentHookOutcomes } from './managed-agent-hook-status-report'

export type ManagedAgentHookRemoveOptions = {
  agents?: readonly Target[]
  launchSettings?: AgentLaunchProfileSettings
}
export type ManagedAgentHookCleanupOptions = ManagedAgentHookRemoveOptions & {
  keepSharedEntries?: boolean
}
export type ManagedAgentHookCleanupResult = {
  pendingAgents: Target[]
  statuses: Status[]
  removedAgents: Target[]
  failedAgents: Target[]
  retainedSharedAgents: Target[]
}

const ASYNC = new Set<Target>(reg.MANAGED_AGENT_HOOK_ASYNC_REMOVERS.map(([a]) => a))
const SHARED = 'Managed hook entries were retained for another Orca instance.'
const STILL_PRESENT = 'Managed hooks are still present after removal.'
const claudeStatus = (
  state: Status['state'],
  configPath: string,
  managedHooksPresent: boolean,
  detail: string
): Status => ({ agent: 'claude', state, configPath, managedHooksPresent, detail })
const err = (agent: Target, e: unknown, configPath = ''): Status => ({
  agent,
  state: 'error',
  configPath,
  managedHooksPresent: false,
  detail: e instanceof Error ? e.message : String(e)
})
const pick = <T extends readonly [Target, unknown]>(l: readonly T[], a?: readonly Target[]) =>
  a ? l.filter(([k]) => a.includes(k)) : l
const runEach = <T>(
  l: readonly (readonly [Target, T])[],
  fn: (a: Target, f: T) => Status | Promise<Status>
) =>
  Promise.all(
    l.map(([a, f]) =>
      Promise.resolve()
        .then(() => fn(a, f))
        .catch((e) => err(a, e))
    )
  )

export const removeManagedAgentHooksAsync = (opts: ManagedAgentHookRemoveOptions = {}) => {
  const list = pick(reg.MANAGED_AGENT_HOOK_ASYNC_REMOVERS, opts.agents)
  clearManagedAgentHookOutcomes(list.map(([a]) => a))
  return runEach(list, (_a, remove) => remove())
}

export const getManagedAgentHookStatuses = (opts: { agents?: readonly Target[] } = {}) =>
  runEach(pick(reg.MANAGED_AGENT_HOOK_STATUS_READERS, opts.agents), (_a, get) => get())

async function verifyClaudeAgentView(
  dir: string,
  kind: 'default' | 'profile' | 'custom'
): Promise<Status | null> {
  const where =
    kind === 'custom'
      ? ' in custom CLAUDE_CONFIG_DIR'
      : kind === 'profile'
        ? ' in managed Claude profile'
        : ''
  const keybindingsPath = join(dir, 'keybindings.json')
  const chord = await readClaudeAgentViewChord(dir)
  if (chord === undefined) {
    return claudeStatus(
      'error',
      keybindingsPath,
      false,
      `Could not read Claude Agent View keybindings.json${where}.`
    )
  }
  if (chord !== null) {
    return claudeStatus(
      'installed',
      keybindingsPath,
      true,
      `Claude Agent View binding remains${where}.`
    )
  }
  const markerPath = join(dir, markerName)
  const marker = readHooksJson(markerPath)
  if (!marker) {
    return claudeStatus(
      'error',
      markerPath,
      false,
      `Could not read Claude Agent View marker${where}.`
    )
  }
  if (marker.owner === ownership.owner && marker.cleanupPending === true) {
    return claudeStatus(
      'partial',
      markerPath,
      true,
      `Claude Agent View cleanup is still pending${where}.`
    )
  }
  const legacyPath = join(
    dir,
    'skills',
    CLAUDE_AGENT_VIEW_PLUGIN,
    '.claude-plugin',
    'orca-managed.json'
  )
  const legacy = readHooksJson(legacyPath)
  if (!legacy) {
    return claudeStatus(
      'error',
      legacyPath,
      false,
      `Could not read legacy Claude Agent View marker${where}.`
    )
  }
  return legacy.owner === ownership.owner
    ? claudeStatus(
        'installed',
        legacyPath,
        true,
        `Legacy Claude Agent View plugin remains${where}.`
      )
    : null
}

async function verifyClaudeDir(dir: string, kind: 'profile' | 'custom'): Promise<Status | null> {
  const status = claudeHookService.getStatus({ configDir: dir })
  if (status.state === 'error') {
    return kind === 'custom'
      ? {
          ...status,
          detail: status.detail
            ? `${status.detail} (custom CLAUDE_CONFIG_DIR)`
            : 'Could not verify Claude settings.json in custom CLAUDE_CONFIG_DIR.'
        }
      : status
  }
  if (status.state !== 'not_installed' || status.managedHooksPresent) {
    return {
      ...status,
      detail:
        kind === 'custom'
          ? 'Claude hooks remain in custom CLAUDE_CONFIG_DIR.'
          : (status.detail ?? 'Managed Claude profile still has Orca hooks installed.')
    }
  }
  return verifyClaudeAgentView(dir, kind)
}

async function verifyClaudeCleanup(
  base: Status,
  opts: ManagedAgentHookCleanupOptions
): Promise<Status> {
  if (base.state !== 'not_installed' || base.managedHooksPresent) {
    return base
  }
  const defaultDir = resolve(hookDefaultConfigDir(CLAUDE_HOOK_SETTINGS))
  const defaultView = await verifyClaudeAgentView(defaultDir, 'default')
  if (defaultView) {
    return defaultView
  }
  const userData = getAppEnvironment().getPath('userData')
  let profileHomes: string[]
  try {
    profileHomes = await new ClaudeProfileHomesCache(userData).accountHomesAsync({
      strictErrors: true
    })
  } catch (e) {
    return err('claude', e, join(userData, 'claude-profiles'))
  }
  const seen = new Set<string>([defaultDir])
  for (const profileHome of profileHomes) {
    const resolved = resolve(profileHome)
    seen.add(resolved)
    const issue = await verifyClaudeDir(resolved, 'profile')
    if (issue) {
      return issue
    }
  }
  const cachedEnv = await resolveLoginShellEnvironment({ cachedOnly: true }).catch(() => ({}))
  const home = homedir()
  for (const raw of [
    opts.launchSettings?.agentDefaultEnv?.claude?.CLAUDE_CONFIG_DIR,
    readUserClaudeConfigDirAsSet(process.env),
    readUserClaudeConfigDirAsSet(cachedEnv)
  ]) {
    if (typeof raw !== 'string' || !raw.trim()) {
      continue
    }
    const expanded = expandLeadingHomePath(raw, home)
    if (!isAbsolute(expanded)) {
      return claudeStatus(
        'error',
        raw,
        false,
        'Custom CLAUDE_CONFIG_DIR is not an absolute path and cannot be verified.'
      )
    }
    const customDir = resolve(expanded)
    if (seen.has(customDir)) {
      continue
    }
    seen.add(customDir)
    const issue = await verifyClaudeDir(customDir, 'custom')
    if (issue) {
      return issue
    }
  }
  return base
}

export async function runManagedAgentHookCleanup(
  opts: ManagedAgentHookCleanupOptions,
  deps: {
    removeSync: (o: ManagedAgentHookRemoveOptions) => Promise<Status[]>
    removeAsync?: typeof removeManagedAgentHooksAsync
    getStatuses?: typeof getManagedAgentHookStatuses
    verifyClaude?: typeof verifyClaudeCleanup
  }
): Promise<ManagedAgentHookCleanupResult> {
  const scope = pick(reg.MANAGED_AGENT_HOOK_REMOVERS, opts.agents).map(([a]) => a)
  const statuses: Status[] = []
  const removedAgents: Target[] = []
  const failedAgents: Target[] = []
  const retainedSharedAgents: Target[] = []
  if (!scope.length) {
    return { pendingAgents: [], statuses, removedAgents, failedAgents, retainedSharedAgents }
  }
  const sync = scope.filter((a) => !ASYNC.has(a))
  const asyncA = scope.filter((a) => ASYNC.has(a))
  const ls = opts.launchSettings
  const get = deps.getStatuses ?? getManagedAgentHookStatuses
  const rmA = deps.removeAsync ?? removeManagedAgentHooksAsync
  const verifyClaude = deps.verifyClaude ?? verifyClaudeCleanup
  const rawByAgent = new Map<Target, Status>()
  if (!opts.keepSharedEntries) {
    const rawList = [
      ...(sync.length ? await deps.removeSync({ agents: sync, launchSettings: ls }) : []),
      ...(asyncA.length ? await rmA({ agents: asyncA, launchSettings: ls }) : [])
    ]
    for (const s of rawList) {
      rawByAgent.set(s.agent, s)
    }
  }
  const toVerify = opts.keepSharedEntries
    ? scope
    : scope.filter((a) => {
        const s = rawByAgent.get(a)
        return s !== undefined && s.state !== 'error'
      })
  const verifiedByAgent = new Map(
    (toVerify.length ? await get({ agents: toVerify }) : []).map((s) => [s.agent, s])
  )
  for (const agent of scope) {
    const raw = opts.keepSharedEntries ? undefined : rawByAgent.get(agent)
    if (!opts.keepSharedEntries && (!raw || raw.state === 'error')) {
      statuses.push(raw ?? err(agent, 'Managed hook cleanup returned no status.'))
      failedAgents.push(agent)
      continue
    }
    const verified = verifiedByAgent.get(agent)
    if (!verified) {
      statuses.push(err(agent, 'Managed hook status verification returned no status.'))
      failedAgents.push(agent)
      continue
    }
    const s = agent === 'claude' ? await verifyClaude(verified, opts) : verified
    const removed = s.state === 'not_installed' && !s.managedHooksPresent
    const shared = opts.keepSharedEntries || (ASYNC.has(agent) && s.managedHooksPresent)
    const retained = s.state !== 'error' && !removed && shared
    const finalStatus = retained
      ? { ...s, detail: s.detail ?? raw?.detail ?? SHARED }
      : !removed && s.state !== 'error'
        ? { ...s, detail: s.detail ?? raw?.detail ?? STILL_PRESENT }
        : s
    statuses.push(finalStatus)
    ;(removed ? removedAgents : retained ? retainedSharedAgents : failedAgents).push(agent)
  }
  return { pendingAgents: scope, statuses, removedAgents, failedAgents, retainedSharedAgents }
}
