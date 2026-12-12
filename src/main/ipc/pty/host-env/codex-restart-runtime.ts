import { dropAgentResumeArgvFromCommand } from '../../../../shared/agent-launch/startup/agent-resume-argv-drop'
import {
  normalizeAgentProviderSession,
  type AgentProviderSessionMetadata
} from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import { readCodexPaneAccount } from '../../../codex/configuration/homes/codex-pane-account-registry'
import { THREAD_LOCK_NAME } from '../../../codex/history/shared-store/codex-thread-lock-probe-scripts'
import type { RuntimePtyController } from '../../../runtime/terminal/lifecycle/runtime-pty-controller-contract'
import type { RuntimePtySpawnState } from '../runtime/spawn-state'
import { ptyIncarnationById } from '../provider/ownership-state'
import { tryGetProviderForPty } from '../provider/registry'
import { agentPaneReplacementAccessCheck } from '../runtime/replacement-agent-access'
import { ProjectAgentAccessError } from '../../../agent-launch/access/project-agent-access-error'
import {
  CODEX_WINDOWS_RESTART_KEPT_RUNNING,
  CODEX_WINDOWS_RESTART_UNAVAILABLE,
  type PrepareCodexResumeHomeArgs,
  type PreparedCodexResumeHome
} from './codex-resume'
type RuntimeCodexRestartEntry = {
  resumeOnSelectedAccount: boolean
  prepared?: PreparedCodexResumeHome | null
}
const windowsFallbackLockProvenPtyIds = new Set<string>()
const pendingRuntimeCodexAccountRestarts = new Map<string, RuntimeCodexRestartEntry>()
const runtimeWindowsFallbackSpawns = new WeakSet<RuntimePtySpawnState>()
export function armRuntimeCodexAccountRestart(
  paneKey: string,
  entry: RuntimeCodexRestartEntry
): () => void {
  pendingRuntimeCodexAccountRestarts.set(paneKey, entry)
  return () => {
    if (pendingRuntimeCodexAccountRestarts.get(paneKey) === entry) {
      pendingRuntimeCodexAccountRestarts.delete(paneKey)
    }
  }
}
export const takeRuntimeCodexAccountRestart = (paneKey: string | undefined) => {
  const entry = paneKey ? pendingRuntimeCodexAccountRestarts.get(paneKey) : undefined
  if (entry && paneKey) {
    pendingRuntimeCodexAccountRestarts.delete(paneKey)
  }
  return entry
}
export const markRuntimeWindowsFallbackSpawn = (ctx: RuntimePtySpawnState): void =>
  void runtimeWindowsFallbackSpawns.add(ctx)
export const takeRuntimeWindowsFallbackSpawn = (ctx: RuntimePtySpawnState): boolean =>
  runtimeWindowsFallbackSpawns.delete(ctx)
export function rememberWindowsFallbackLockProvenPty(ptyId: string): void {
  windowsFallbackLockProvenPtyIds.delete(ptyId)
  windowsFallbackLockProvenPtyIds.add(ptyId)
  if (windowsFallbackLockProvenPtyIds.size > 256) {
    windowsFallbackLockProvenPtyIds.delete(windowsFallbackLockProvenPtyIds.values().next().value!)
  }
}
export async function readCodexRestartOwner(ptyId: string) {
  const provider = tryGetProviderForPty(ptyId)
  const incarnation = ptyIncarnationById.get(ptyId)
  const record = await readCodexPaneAccount(ptyId)
  const isCurrent = () =>
    Boolean(provider) &&
    tryGetProviderForPty(ptyId) === provider &&
    ptyIncarnationById.get(ptyId) === incarnation
  const wsl =
    isCurrent() &&
    (record
      ? record.selectionKey.startsWith('wsl:')
      : provider?.hasProvenWslPty?.(ptyId, incarnation) === true)
  return { record, isCurrent, wsl }
}
export async function prepareWindowsCodexAccountRestart(args: {
  replacesPtyId: string
  resumeProviderSession: AgentProviderSessionMetadata | undefined
  command: string | undefined
  launchEnv?: NodeJS.ProcessEnv
  shareHistoryAcrossAccounts: boolean
  prepareCodexResumeHome: (args: PrepareCodexResumeHomeArgs) => PreparedCodexResumeHome | null
  beforeStop?: () => void
  assertAgentAccess?: (candidateHomes?: readonly string[]) => Promise<void>
  stop: (candidateHomes?: readonly string[]) => Promise<void>
  hasStopResult: () => boolean
}): Promise<{ prepared: PreparedCodexResumeHome | null; keptOldAccount?: boolean } | null> {
  let stopStarted = false
  const runStop = async (candidateHomes?: readonly string[]) => {
    stopStarted = true
    await args.stop(candidateHomes)
  }
  const providerSession = normalizeAgentProviderSession(args.resumeProviderSession)
  const owner =
    process.platform === 'win32' && args.shareHistoryAcrossAccounts && providerSession
      ? await readCodexRestartOwner(args.replacesPtyId)
      : null
  if (!owner || owner.wsl || !providerSession) {
    await runStop()
    return null
  }
  if (
    !providerSession.transcriptPath ||
    !THREAD_LOCK_NAME.test(`${providerSession.id}.lock`) ||
    !args.command ||
    dropAgentResumeArgvFromCommand({ command: args.command, agent: 'codex', providerSession })
      .status !== 'dropped'
  ) {
    throw new Error(CODEX_WINDOWS_RESTART_KEPT_RUNNING)
  }
  const prepareHome = (
    useSelectedAccount: boolean,
    accountRestart?: PrepareCodexResumeHomeArgs['accountRestart']
  ) =>
    args.prepareCodexResumeHome({
      launchAgent: 'codex',
      providerSession,
      target: { runtime: 'host' },
      launchEnv: args.launchEnv,
      useSelectedAccount,
      ...(accountRestart && { accountRestart })
    })
  const prepared = prepareHome(true, {
    ptyId: args.replacesPtyId,
    homeRoute: owner.record?.homeRoute,
    allowIdlePreStopCheck: windowsFallbackLockProvenPtyIds.has(args.replacesPtyId),
    stop: async (candidateHomes) => {
      if (args.assertAgentAccess) {
        await args.assertAgentAccess(candidateHomes)
      }
      if (!owner.isCurrent()) {
        throw new Error('terminal_pane_owner_changed')
      }
      args.beforeStop?.()
      await runStop(candidateHomes)
      if (args.hasStopResult()) {
        windowsFallbackLockProvenPtyIds.delete(args.replacesPtyId)
      }
    }
  })
  const fallbackOldSession = () => ({ keptOldAccount: true as const, prepared: prepareHome(false) })
  try {
    const resolved = prepared ? await prepared.preparation : null
    if (!prepared || resolved?.outcome !== 'resume' || !args.hasStopResult()) {
      if (stopStarted && args.hasStopResult()) {
        return fallbackOldSession()
      }
      throw new Error(CODEX_WINDOWS_RESTART_KEPT_RUNNING)
    }
    return { prepared, ...(resolved.windowsRestartKeptOldAccount && { keptOldAccount: true }) }
  } catch (error) {
    if (stopStarted && args.hasStopResult()) {
      return fallbackOldSession()
    }
    throw error instanceof Error && error.message === CODEX_WINDOWS_RESTART_UNAVAILABLE
      ? new Error(CODEX_WINDOWS_RESTART_KEPT_RUNNING)
      : error
  }
}
export async function stopAgentPaneWithOptionalCodexAccountPrep<Refusal extends string>(args: {
  ptyController: RuntimePtyController
  useCodexAccountPrep: boolean
  intentionalPtyStops: {
    mark: (
      ptyId: string,
      reason: 'replaced-resume' | 'replaced',
      inc: string | null
    ) => (s: boolean) => void
  }
  pty: { ptyId: string; worktreeId: string; incarnationId?: string | null }
  tabId: string
  leafId: string
  paneKey: string
  providerSession: AgentProviderSessionMetadata | null
  command: string | undefined
  launchEnv?: NodeJS.ProcessEnv
  checkBeforeStop: () => Refusal | null
  replacementAccess?: {
    store: Parameters<typeof agentPaneReplacementAccessCheck>[0]
    request: Parameters<typeof agentPaneReplacementAccessCheck>[2]
    prepare: Parameters<typeof agentPaneReplacementAccessCheck>[3]
  }
}) {
  const { ptyController, pty, tabId, leafId, paneKey, providerSession, checkBeforeStop } = args
  const pane = { worktreeId: pty.worktreeId, connectionId: null, tabId, leafId }
  const assertAgentAccess =
    args.replacementAccess &&
    agentPaneReplacementAccessCheck(
      args.replacementAccess.store,
      ptyController,
      {
        ...args.replacementAccess.request,
        ...pane,
        ...(providerSession && { resumeProviderSession: providerSession })
      },
      args.replacementAccess.prepare,
      args.useCodexAccountPrep
    )
  let preStopRefusal: Refusal | null = null
  let stopAttempted = false
  let stopped = false
  let releasePaneCreate: (() => void) | undefined
  let releaseCodexRestart: (() => void) | undefined
  let accessChecked = false
  const release = () => {
    releaseCodexRestart?.()
    releasePaneCreate?.()
  }
  const fail = (
    refusal: Refusal | 'busy' | 'stop_failed' | 'create_failed' | 'project_agent_access_denied'
  ) => ({
    ok: false as const,
    refusal,
    stopped,
    release
  })
  const okResult = (keptOldAccount?: boolean) => ({
    ok: true as const,
    stopped: true as const,
    ...(keptOldAccount && { keptOldAccount: true as const }),
    release
  })
  const claimPane = () => (releasePaneCreate ??= ptyController.claimStablePaneCreate?.(pane))
  const checkAccess = async (candidateHomes?: readonly string[]) => {
    claimPane()
    await assertAgentAccess?.(candidateHomes)
    accessChecked = true
  }
  const runStop = async (candidateHomes?: readonly string[]) => {
    if (assertAgentAccess && !accessChecked) {
      await checkAccess(candidateHomes)
    }
    const refusal = checkBeforeStop()
    if (refusal) {
      preStopRefusal = refusal
      return false
    }
    claimPane()
    const settleStop = args.intentionalPtyStops.mark(
      pty.ptyId,
      providerSession ? 'replaced-resume' : 'replaced',
      pty.incarnationId ?? null
    )
    stopAttempted = true
    try {
      stopped = (await ptyController.stopAndWait?.(pty.ptyId)) === true
    } finally {
      settleStop(stopped)
    }
    return stopped
  }
  const initialRefusal = checkBeforeStop()
  if (initialRefusal) {
    return fail(initialRefusal)
  }
  const prepare = args.useCodexAccountPrep ? ptyController.prepareCodexAccountRestart : undefined
  if (!prepare || !providerSession) {
    try {
      return (await runStop()) ? okResult() : fail(preStopRefusal ?? 'stop_failed')
    } catch (error) {
      if (error instanceof ProjectAgentAccessError && !stopped) {
        return fail('project_agent_access_denied')
      }
      release()
      throw error
    }
  }
  try {
    const prepared = await prepare({
      paneKey,
      replacesPtyId: pty.ptyId,
      resumeProviderSession: providerSession,
      command: args.command,
      launchEnv: args.launchEnv,
      ...(assertAgentAccess && { assertAgentAccess: checkAccess }),
      beforeStop: () => {
        const refusal = checkBeforeStop()
        if (refusal) {
          preStopRefusal = refusal
          throw new Error(refusal)
        }
      },
      stop: async (candidateHomes) => {
        if (!(await runStop(candidateHomes))) {
          throw new Error(preStopRefusal ?? 'stop_failed')
        }
      },
      hasStopResult: () => stopped
    })
    releaseCodexRestart = prepared.release
    return stopped ? okResult(prepared.keptOldAccount) : fail(preStopRefusal ?? 'stop_failed')
  } catch (error) {
    if (error instanceof ProjectAgentAccessError && !stopped) {
      return fail('project_agent_access_denied')
    }
    return fail(
      stopped ? 'create_failed' : (preStopRefusal ?? (stopAttempted ? 'stop_failed' : 'busy'))
    )
  }
}
