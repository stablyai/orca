import { isRestoreSpawnIntent } from '../../../shared/terminal/pty/admission/spawn-admission-contract'
import {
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
    updates: { agentHookAdmission: AgentHookAdmission },
    options?: { shouldUpdate?: (current: NoticeSettings) => boolean }
  ) => Promise<unknown>
  isWritesFrozen?: () => boolean
}

/** A committed launch: only a fresh local process the user started can settle the first-launch notice. */
export type CliAgentLaunchCandidate = {
  agent: string | null | undefined
  eligible: boolean
  send: (notice: AgentHookNotice) => unknown
}

/** `typed`: an agent the shell's foreground scan found; otherwise the spawn request. */
export type CliLaunch =
  | 'typed'
  | {
      connectionId?: string | null
      wslDistro?: string | null
      spawnIntent?: unknown
      resumeProviderSession?: unknown
    }

/** A new local process the user asked for, or an agent typed in a shell since main attached. */
export function isFreshLocalCliLaunch(
  launch: CliLaunch,
  run: { freshSpawn: boolean; firstUserInputAt: number | null }
): boolean {
  return launch === 'typed'
    ? run.firstUserInputAt !== null
    : run.freshSpawn &&
        !launch.connectionId &&
        !launch.wslDistro &&
        !isRestoreSpawnIntent(launch.spawnIntent) &&
        launch.resumeProviderSession == null
}

/** `installed`, a failed status, or null when the install was skipped or its result is unknown. */
export type FirstCliLaunchVerdict = 'installed' | AgentHookInstallStatus | null

export type FirstCliLaunchDeps = {
  store?: FirstCliLaunchStore
  verify?: (agent: AgentHookWriteTarget) => Promise<FirstCliLaunchVerdict>
  reportFailure?: (status: AgentHookInstallStatus) => void
}

let settleChain: Promise<unknown> = Promise.resolve()
let desktop: Required<FirstCliLaunchDeps> | undefined
// One failure toast per agent per app session; the phase stays armed for a later launch.
const failureShown = new Set<string>()

/** Only the desktop app binds its profile and installers; serve mode and headless hosts never show the notice. */
export function bindFirstCliLaunch(deps: Required<FirstCliLaunchDeps>): void {
  desktop = deps
}

function serialize(run: () => Promise<boolean>): Promise<boolean> {
  const next = settleChain.then(run, run).catch((error: unknown) => {
    console.warn('[agent-hooks] CLI hooks notice failed:', error)
    return false
  })
  settleChain = next
  return next
}

/** Settles awaiting_launch once; returns whether this call settled it. */
async function settleAwaitingLaunch(store: FirstCliLaunchStore): Promise<boolean> {
  const admission = readAgentHookAdmission(store.getSettings())
  if (admission?.phase !== 'awaiting_launch' || isHookStartupQuitting(store)) {
    return false
  }
  await store.updateSettingsAndFlush(
    { agentHookAdmission: { ...admission, phase: 'settled' } },
    { shouldUpdate: (current) => readAgentHookAdmission(current)?.phase === 'awaiting_launch' }
  )
  return readAgentHookAdmission(store.getSettings())?.phase === 'settled'
}

/** The first eligible CLI launch shows the notice after a verified install, or the failure toast. */
export function noteCommittedCliAgentLaunch(
  candidate: CliAgentLaunchCandidate,
  deps: FirstCliLaunchDeps = {}
): Promise<boolean> {
  const store = deps.store ?? desktop?.store
  const verify = deps.verify ?? desktop?.verify
  const reportFailure = deps.reportFailure ?? desktop?.reportFailure
  const target = candidate.agent ? normalizeAgentHookWriteTarget(candidate.agent) : null
  const eligible = (): boolean =>
    Boolean(store && target && verify) &&
    readAgentHookAdmission(store!.getSettings())?.phase === 'awaiting_launch' &&
    isAgentStatusHooksEnabledForAgent(store!.getSettings(), target!)
  if (!candidate.eligible || !eligible()) {
    return Promise.resolve(false)
  }
  return serialize(async () => {
    if (!eligible()) {
      return false
    }
    const verdict = await verify!(target!)
    if (verdict !== 'installed') {
      if (verdict && !failureShown.has(target!) && eligible()) {
        failureShown.add(target!)
        reportFailure?.(verdict)
        candidate.send({ kind: 'failed', status: verdict })
      }
      return false
    }
    if (!(await settleAwaitingLaunch(store!))) {
      return false
    }
    candidate.send({ kind: 'on' })
    return true
  })
}

/** A desktop edit that moved the global default from Chat to CLI and installed without failures. */
export function noteGlobalCliDefault(
  store: FirstCliLaunchStore,
  before: NoticeSettings,
  after: NoticeSettings,
  failures: readonly AgentHookInstallStatus[],
  send: (notice: AgentHookNotice) => unknown
): Promise<boolean> {
  if (
    before.agentDefaultSurface !== 'chat' ||
    after.agentDefaultSurface === 'chat' ||
    failures.length > 0 ||
    after.agentStatusHooksEnabled === false ||
    (readAgentHookAdmission(after)?.phase ?? 'waiting') === 'waiting'
  ) {
    return Promise.resolve(false)
  }
  return serialize(async () => {
    // The notice shows once: this edit settles a profile still waiting for its first launch.
    await settleAwaitingLaunch(store)
    send({ kind: 'on' })
    return true
  })
}

export function resetFirstCliLaunchHookNoticeForTesting(): void {
  settleChain = Promise.resolve()
  desktop = undefined
  failureShown.clear()
}
