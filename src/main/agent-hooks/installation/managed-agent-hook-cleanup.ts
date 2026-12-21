import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import type {
  AgentHookInstallStatus as Status,
  AgentHookTarget as Target
} from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import * as view from '../../../shared/agent-hook-listener/providers/claude/view/claude-agent-view'
import type { AgentLaunchProfileSettings } from '../../../shared/agent-launch/choices/tui-agent-launch-defaults'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { ClaudeProfileHomesCache } from '../../claude-accounts/profiles/claude-profile-homes'
import { readUserClaudeConfigDirAsSet } from '../../claude-accounts/profiles/claude-profile-paths'
import { markerName, ownership } from '../../claude/agent-view/agent-view-binding-plan'
import { parseClaudeAgentViewBindings } from '../../claude/agent-view/agent-view-keybindings'
import { claudeHookService } from '../../claude/hook-service'
import { hookDefaultConfigDir } from '../../claude/hooks/hook-default-config-dir'
import * as cs from '../../claude/hooks/hook-settings'
import { expandLeadingHomePath } from '../../filesystem/home-path-expansion'
import { captureLoginShellEnvironment } from '../../startup/shell-environment/login-shell-environment'
import type { HooksConfig } from './configuration/hook-config-schema'
import { isPlainObject, readHooksJson } from './configuration/hooks-json-read'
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
const LOGIN_ENV_ERR =
  'Could not verify login-shell CLAUDE_CONFIG_DIR: login-shell environment is unavailable.'
const ORCA_ACTION = `command:${view.CLAUDE_AGENT_VIEW_COMMAND}`
const PLUGIN = view.CLAUDE_AGENT_VIEW_PLUGIN
const WHERE = {
  default: '',
  standard: ' in default ~/.claude home',
  profile: ' in managed Claude profile',
  custom: ' in custom CLAUDE_CONFIG_DIR'
} as const
type ClaudeDirKind = keyof typeof WHERE
const err = (agent: Target, e: unknown, configPath = ''): Status => ({
  agent,
  state: 'error',
  configPath,
  managedHooksPresent: false,
  detail: e instanceof Error ? e.message : String(e)
})
const cStatus = (state: 'error' | 'installed' | 'partial', p: string, detail: string): Status => ({
  agent: 'claude',
  state,
  configPath: p,
  managedHooksPresent: state !== 'error',
  detail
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

const hasOrcaBinding = (c: HooksConfig): boolean =>
  Array.isArray(c.bindings) &&
  c.bindings.some(
    (b) =>
      isPlainObject(b) &&
      isPlainObject(b.bindings) &&
      Object.values(b.bindings).includes(ORCA_ACTION)
  )

async function verifyClaudeAgentView(dir: string, kind: ClaudeDirKind): Promise<Status | null> {
  const w = WHERE[kind]
  const kbPath = join(dir, 'keybindings.json')
  const kb = await readFile(kbPath, 'utf8')
    .then<HooksConfig | null>((raw) => {
      const c = parseClaudeAgentViewBindings(raw)
      return c && (c.bindings === undefined || Array.isArray(c.bindings)) ? c : null
    })
    .catch((e: unknown): HooksConfig | null => (isDefinitiveAbsence(e) ? {} : null))
  if (!kb || hasOrcaBinding(kb)) {
    return kb
      ? cStatus('installed', kbPath, `Claude Agent View binding remains${w}.`)
      : cStatus('error', kbPath, `Could not read Claude Agent View keybindings.json${w}.`)
  }
  const mp = join(dir, markerName)
  const m = readHooksJson(mp)
  if (!m || (m.owner === ownership.owner && m.cleanupPending !== false)) {
    const pending = m?.cleanupPending === true
    return !m
      ? cStatus('error', mp, `Could not read Claude Agent View marker${w}.`)
      : cStatus(
          pending ? 'partial' : 'installed',
          mp,
          pending
            ? `Claude Agent View cleanup is still pending${w}.`
            : `Claude Agent View ownership marker remains${w}.`
        )
  }
  const lp = join(dir, 'skills', PLUGIN, '.claude-plugin', 'orca-managed.json')
  const l = readHooksJson(lp)
  return !l
    ? cStatus('error', lp, `Could not read legacy Claude Agent View marker${w}.`)
    : l.owner === ownership.owner
      ? cStatus('installed', lp, `Legacy Claude Agent View plugin remains${w}.`)
      : null
}

async function verifyClaudeDir(
  dir: string,
  kind: 'standard' | 'profile' | 'custom'
): Promise<Status | null> {
  if (kind === 'standard') {
    const p = join(dir, 'settings.json')
    const c = readHooksJson(p)
    const cfg = cs.CLAUDE_HOOK_SETTINGS
    if (!c) {
      return cStatus('error', p, 'Could not parse Claude settings.json in default ~/.claude home.')
    }
    const found =
      cs.removeManagedHooks(c, cs.getManagedScriptFileName(cfg)).changed ||
      cs.getStatusLineSlotState(c, cs.getStatusLineScriptFileName(cfg)) === 'managed'
    return found
      ? cStatus('installed', p, 'Claude hooks remain in default ~/.claude home.')
      : verifyClaudeAgentView(dir, kind)
  }
  const s = claudeHookService.getStatus({ configDir: dir })
  if (s.state === 'not_installed' && !s.managedHooksPresent) {
    return verifyClaudeAgentView(dir, kind)
  }
  const custom = kind === 'custom'
  const errDetail = s.detail
    ? `${s.detail} (custom CLAUDE_CONFIG_DIR)`
    : 'Could not verify Claude settings.json in custom CLAUDE_CONFIG_DIR.'
  const presentDetail = custom
    ? 'Claude hooks remain in custom CLAUDE_CONFIG_DIR.'
    : (s.detail ?? 'Managed Claude profile still has Orca hooks installed.')
  return { ...s, detail: s.state === 'error' ? (custom ? errDetail : s.detail) : presentDetail }
}

async function verifyCustomClaudeDir(
  raw: unknown,
  home: string,
  seen: Set<string>
): Promise<Status | null> {
  if (typeof raw !== 'string' || !raw.trim()) {
    return null
  }
  const expanded = expandLeadingHomePath(raw, home)
  if (!isAbsolute(expanded)) {
    return cStatus(
      'error',
      raw,
      'Custom CLAUDE_CONFIG_DIR is not an absolute path and cannot be verified.'
    )
  }
  const d = resolve(expanded)
  return seen.has(d) ? null : (seen.add(d), verifyClaudeDir(d, 'custom'))
}

async function verifyClaudeCleanup(
  base: Status,
  opts: ManagedAgentHookCleanupOptions
): Promise<Status> {
  if (base.state !== 'not_installed' || base.managedHooksPresent) {
    return base
  }
  const home = homedir()
  const cfg = cs.CLAUDE_HOOK_SETTINGS
  const defaultDir = resolve(hookDefaultConfigDir(cfg))
  const seen = new Set<string>([defaultDir])
  const stdDir = resolve(join(home, cfg.configDirName))
  const early =
    (await verifyClaudeAgentView(defaultDir, 'default')) ??
    (seen.has(stdDir) ? null : (seen.add(stdDir), await verifyClaudeDir(stdDir, 'standard')))
  if (early) {
    return early
  }
  const userData = getAppEnvironment().getPath('userData')
  const homes = await new ClaudeProfileHomesCache(userData)
    .accountHomesAsync({ strictErrors: true })
    .catch((e: unknown) => err('claude', e, join(userData, 'claude-profiles')))
  if (!Array.isArray(homes)) {
    return homes
  }
  for (const p of homes) {
    const d = resolve(p)
    seen.add(d)
    const issue = await verifyClaudeDir(d, 'profile')
    if (issue) {
      return issue
    }
  }
  for (const raw of [
    opts.launchSettings?.agentDefaultEnv?.claude?.CLAUDE_CONFIG_DIR,
    readUserClaudeConfigDirAsSet(process.env)
  ]) {
    const issue = await verifyCustomClaudeDir(raw, home, seen)
    if (issue) {
      return issue
    }
  }
  const login = await captureLoginShellEnvironment({ cachedOnly: true }).catch((e: unknown) =>
    err('claude', e)
  )
  if ('agent' in login || login.status !== 'captured') {
    return 'agent' in login ? login : cStatus('error', '', LOGIN_ENV_ERR)
  }
  return (await verifyCustomClaudeDir(readUserClaudeConfigDirAsSet(login.env), home, seen)) ?? base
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
  const ls = opts.launchSettings
  const sync = scope.filter((a) => !ASYNC.has(a))
  const asyncA = scope.filter((a) => ASYNC.has(a))
  const get = deps.getStatuses ?? getManagedAgentHookStatuses
  const rmA = deps.removeAsync ?? removeManagedAgentHooksAsync
  const verifyClaude = deps.verifyClaude ?? verifyClaudeCleanup
  const rawList = opts.keepSharedEntries
    ? []
    : [
        ...(sync.length ? await deps.removeSync({ agents: sync, launchSettings: ls }) : []),
        ...(asyncA.length ? await rmA({ agents: asyncA, launchSettings: ls }) : [])
      ]
  const rawByAgent = new Map<Target, Status>(rawList.map((s) => [s.agent, s]))
  const toVerify = opts.keepSharedEntries
    ? scope
    : scope.filter((a) => rawByAgent.has(a) && rawByAgent.get(a)?.state !== 'error')
  const verifiedByAgent = new Map(
    (toVerify.length ? await get({ agents: toVerify }) : []).map((s) => [s.agent, s])
  )
  for (const agent of scope) {
    const raw = opts.keepSharedEntries ? undefined : rawByAgent.get(agent)
    const badRaw = !opts.keepSharedEntries && (!raw || raw.state === 'error')
    const verified = badRaw ? undefined : verifiedByAgent.get(agent)
    if (badRaw || !verified) {
      statuses.push(
        badRaw
          ? (raw ?? err(agent, 'Managed hook cleanup returned no status.'))
          : err(agent, 'Managed hook status verification returned no status.')
      )
      failedAgents.push(agent)
      continue
    }
    const s = agent === 'claude' ? await verifyClaude(verified, opts) : verified
    const removed = s.state === 'not_installed' && !s.managedHooksPresent
    const retained =
      s.state !== 'error' &&
      !removed &&
      (opts.keepSharedEntries || (ASYNC.has(agent) && s.managedHooksPresent))
    const fallbackDetail = retained ? SHARED : STILL_PRESENT
    statuses.push(
      removed || s.state === 'error'
        ? s
        : { ...s, detail: s.detail ?? raw?.detail ?? fallbackDetail }
    )
    ;(removed ? removedAgents : retained ? retainedSharedAgents : failedAgents).push(agent)
  }
  return { pendingAgents: scope, statuses, removedAgents, failedAgents, retainedSharedAgents }
}
