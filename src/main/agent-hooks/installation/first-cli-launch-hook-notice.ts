import { isRestoreSpawnIntent } from '../../../shared/terminal/pty/admission/spawn-admission-contract'
import {
  isAgentHookInstallFailure,
  normalizeAgentHookWriteTarget,
  readAgentHookAdmission,
  type AgentHookAdmission,
  type AgentHookWriteTarget
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type { AgentHookInstallStatus } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import type { AgentHookNotice } from '../../../shared/agent-hook-listener/configuration/agent-hook-notice'
import {
  isAgentStatusHooksEnabledForAgent,
  type AgentStatusHooksSettings
} from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { isHookStartupQuitting } from './agent-hook-birth-proof'

type NoticeSettings = NonNullable<AgentStatusHooksSettings> &
  Partial<Pick<GlobalSettings, 'agentHookAdmission' | 'agentDefaultSurface'>>

export type FirstCliLaunchStore = {
  getSettings: () => NoticeSettings
  updateSettingsAndFlush: (
    updates: Record<string, never>,
    options: {
      shouldUpdate: (current: NoticeSettings) => boolean
      deriveUpdates: (current: NoticeSettings) => { agentHookAdmission: AgentHookAdmission }
    }
  ) => Promise<unknown>
  isWritesFrozen?: () => boolean
}

/** `typed`: an agent typed in a shell, already checked against fresh typed input; otherwise the spawn request. */
export type CliLaunch =
  | 'typed'
  | {
      connectionId?: string | null
      wslDistro?: string | null
      spawnIntent?: unknown
      resumeProviderSession?: unknown
      reopensPane?: unknown
    }

/** A committed launch; only a fresh local process the user started can settle the first-launch notice. */
export type CliAgentLaunchCandidate = {
  agent: string | null | undefined
  launch: CliLaunch
  run: { freshSpawn: boolean }
  send: (notice: AgentHookNotice) => unknown
}

/** A new local process the user asked for, never a restored or reopened pane, or an agent typed in a shell. */
export function isFreshLocalCliLaunch(launch: CliLaunch, run: { freshSpawn: boolean }): boolean {
  return (
    launch === 'typed' ||
    (run.freshSpawn &&
      !launch.connectionId &&
      !launch.wslDistro &&
      !launch.reopensPane &&
      !isRestoreSpawnIntent(launch.spawnIntent) &&
      launch.resumeProviderSession == null)
  )
}

/** `installed`, a failed status, or null when the install was skipped or its result is unknown. */
export type FirstCliLaunchVerdict = 'installed' | AgentHookInstallStatus | null

export type FirstCliLaunchDeps = {
  store?: FirstCliLaunchStore
  verify?: (agent: AgentHookWriteTarget) => Promise<FirstCliLaunchVerdict>
}

let desktop: Required<FirstCliLaunchDeps> | undefined
// One verification per agent at a time; concurrent launches of that agent join it.
const verifying = new Map<AgentHookWriteTarget, Promise<boolean>>()
// One failure toast per agent per app session; the phase stays armed for a later launch.
const failureShown = new Set<string>()

/** Only the desktop app binds its profile and installers; serve mode and headless hosts never show the notice. */
export function bindFirstCliLaunch(deps: Required<FirstCliLaunchDeps>): void {
  desktop = deps
}

const isAwaitingLaunch = (settings: NoticeSettings): boolean =>
  readAgentHookAdmission(settings)?.phase === 'awaiting_launch'

/** Writes only the phase, against the record as the write lands; true only for the committed winner. */
async function settleAwaitingLaunch(
  store: FirstCliLaunchStore,
  accept: (current: NoticeSettings) => boolean
): Promise<boolean> {
  let won = false
  await store.updateSettingsAndFlush(
    {},
    {
      shouldUpdate: (current) =>
        isAwaitingLaunch(current) && accept(current) && !isHookStartupQuitting(store),
      deriveUpdates: (current) => {
        won = true
        return { agentHookAdmission: { ...readAgentHookAdmission(current)!, phase: 'settled' } }
      }
    }
  )
  return won
}

/** The first eligible CLI launch shows the notice after a verified install, or the failure toast. */
export function noteCommittedCliAgentLaunch(
  candidate: CliAgentLaunchCandidate,
  deps: FirstCliLaunchDeps = {}
): Promise<boolean> {
  const store = deps.store ?? desktop?.store
  const verify = deps.verify ?? desktop?.verify
  const target = candidate.agent ? normalizeAgentHookWriteTarget(candidate.agent) : null
  if (
    !store ||
    !verify ||
    !target ||
    verifying.has(target) ||
    !isFreshLocalCliLaunch(candidate.launch, candidate.run)
  ) {
    return Promise.resolve(false)
  }
  const eligible = (settings: NoticeSettings): boolean =>
    isAwaitingLaunch(settings) && isAgentStatusHooksEnabledForAgent(settings, target)
  if (!eligible(store.getSettings())) {
    return Promise.resolve(false)
  }
  const run = (async () => {
    const verdict = await verify(target)
    if (verdict !== null && verdict !== 'installed') {
      if (!failureShown.has(target) && eligible(store.getSettings())) {
        failureShown.add(target)
        candidate.send({ kind: 'failed', status: verdict })
      }
      return false
    }
    if (verdict !== 'installed' || !(await settleAwaitingLaunch(store, eligible))) {
      return false
    }
    failureShown.delete(target)
    candidate.send({ kind: 'on' })
    return true
  })()
    .catch((error: unknown) => {
      console.warn('[agent-hooks] CLI hooks notice failed:', error)
      return false
    })
    .finally(() => verifying.delete(target))
  verifying.set(target, run)
  return run
}

/** A desktop edit that moved the global default from Chat to CLI, verified for the agents it installed. */
export async function noteGlobalCliDefault(
  store: FirstCliLaunchStore,
  before: NoticeSettings,
  after: NoticeSettings,
  statuses: readonly AgentHookInstallStatus[],
  send: (notice: AgentHookNotice) => unknown
): Promise<boolean> {
  const stillCli = (settings: NoticeSettings): boolean =>
    settings.agentDefaultSurface !== 'chat' &&
    settings.agentStatusHooksEnabled !== false &&
    (readAgentHookAdmission(settings)?.phase ?? 'waiting') !== 'waiting' &&
    statuses.every((status) => isAgentStatusHooksEnabledForAgent(settings, status.agent))
  if (
    before.agentDefaultSurface !== 'chat' ||
    after.agentDefaultSurface === 'chat' ||
    !statuses.some((status) => status.state === 'installed') ||
    statuses.some(isAgentHookInstallFailure) ||
    !stillCli(store.getSettings())
  ) {
    return false
  }
  // A profile still awaiting its first launch shows the notice once, to whichever claim settles it.
  if (isAwaitingLaunch(store.getSettings()) && !(await settleAwaitingLaunch(store, stillCli))) {
    return false
  }
  send({ kind: 'on' })
  return true
}

export function resetFirstCliLaunchHookNoticeForTesting(): void {
  desktop = undefined
  verifying.clear()
  failureShown.clear()
}
