import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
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
import {
  CODEX_WINDOWS_RESTART_KEPT_RUNNING,
  CODEX_WINDOWS_RESTART_UNAVAILABLE,
  type PrepareCodexResumeHomeArgs,
  type PreparedCodexResumeHome
} from './codex-resume'
import { isWindowsCodexRestartFallbackOldAccount } from './windows-codex-restart-after-exit'
import type { WindowsExitedCodexRestart } from './windows-codex-restart-after-exit'
export type RuntimeCodexRestartEntry = {
  resumeOnSelectedAccount: boolean
  prepared?: PreparedCodexResumeHome | null
  windowsExitedRestart?: WindowsExitedCodexRestart
}
const windowsFallbackLockProvenPtyIds = new Set<string>()
const pendingRuntimeCodexAccountRestarts = new Map<string, RuntimeCodexRestartEntry>()
const runtimeWindowsFallbackSpawns = new WeakSet<RuntimePtySpawnState>()
export function armRuntimeCodexAccountRestart(
  paneKey: string,
  entry: RuntimeCodexRestartEntry
): () => void {
  const key = parsePaneKey(paneKey)?.leafId ?? paneKey
  pendingRuntimeCodexAccountRestarts.set(key, entry)
  return () => {
    if (pendingRuntimeCodexAccountRestarts.get(key) === entry) {
      pendingRuntimeCodexAccountRestarts.delete(key)
    }
  }
}

export const takeRuntimeCodexAccountRestart = (paneKey: string | undefined) => {
  const key = paneKey && (parsePaneKey(paneKey)?.leafId ?? paneKey)
  const entry = key ? pendingRuntimeCodexAccountRestarts.get(key) : undefined
  if (entry && key) {
    pendingRuntimeCodexAccountRestarts.delete(key)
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
  settings?: Parameters<typeof isWindowsCodexRestartFallbackOldAccount>[0]['settings']
  prepareCodexResumeHome: (args: PrepareCodexResumeHomeArgs) => PreparedCodexResumeHome | null
  beforeStop?: () => void
  stop: () => Promise<void>
  hasStopResult: () => boolean
}): Promise<{
  prepared: PreparedCodexResumeHome | null
  keptOldAccount?: boolean
  releaseWindowsWriterHold?: () => Promise<void>
} | null> {
  let stopStarted = false
  const runStop = async () => {
    stopStarted = true
    await args.stop()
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
    stop: async () => {
      if (!owner.isCurrent()) {
        throw new Error('terminal_pane_owner_changed')
      }
      args.beforeStop?.()
      windowsFallbackLockProvenPtyIds.delete(args.replacesPtyId)
      await runStop()
    }
  })
  const fallbackOldSession = async () => {
    const fallback = prepareHome(false)
    const fallbackResolved = fallback ? await fallback.preparation : null
    if (!fallback || fallbackResolved?.outcome !== 'resume') {
      throw new Error(CODEX_WINDOWS_RESTART_UNAVAILABLE)
    }
    const keptOldAccount = isWindowsCodexRestartFallbackOldAccount({
      ...owner.record,
      settings: args.settings,
      effectiveCodexHomePath: fallbackResolved.codexHomePath
    })
    return { prepared: fallback, ...(keptOldAccount ? { keptOldAccount: true as const } : {}) }
  }
  try {
    const resolved = prepared ? await prepared.preparation : null
    const releaseWindowsWriterHold =
      resolved?.outcome === 'resume' ? resolved.releaseWindowsWriterHold : undefined
    if (!prepared || resolved?.outcome !== 'resume' || !args.hasStopResult()) {
      if (releaseWindowsWriterHold) {
        await releaseWindowsWriterHold().catch(() => {})
      }
      if (stopStarted && args.hasStopResult()) {
        return await fallbackOldSession()
      }
      throw new Error(CODEX_WINDOWS_RESTART_KEPT_RUNNING)
    }
    return {
      prepared,
      ...(resolved.windowsRestartKeptOldAccount && { keptOldAccount: true }),
      ...(releaseWindowsWriterHold ? { releaseWindowsWriterHold } : {})
    }
  } catch (error) {
    if (stopStarted && args.hasStopResult()) {
      return await fallbackOldSession()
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
  worker?: { dispatched: boolean; acquire: () => boolean; stopped: () => void }
  manual?: { stopBegan: boolean }
  claimReplacement?: () => boolean
  checkBeforeStop: () => Refusal | null
}) {
  const { ptyController, pty, tabId, leafId, paneKey, providerSession, checkBeforeStop } = args
  let preStopRefusal: Refusal | 'busy' | null = null
  let stopAttempted = false
  let stopped = false
  let releasePaneCreate: (() => void) | undefined
  let releaseCodexRestart: (() => void) | undefined
  const release = () => {
    releaseCodexRestart?.()
    releasePaneCreate?.()
  }
  const fail = (refusal: Refusal | 'busy' | 'stop_failed' | 'create_failed') => ({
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
  const runStop = async () => {
    releasePaneCreate = ptyController.claimStablePaneCreate?.({
      worktreeId: pty.worktreeId,
      connectionId: null,
      tabId,
      leafId
    })
    if (args.worker?.acquire() === false) {
      preStopRefusal = 'busy'
      return false
    }
    const refusal = checkBeforeStop()
    if (refusal || args.claimReplacement?.() === false) {
      preStopRefusal = refusal ?? 'busy'
      return false
    }
    const settleStop = args.intentionalPtyStops.mark(
      pty.ptyId,
      // A pre-held worker owns the exit already. A late exit must never open a second hold.
      providerSession && !args.worker?.dispatched ? 'replaced-resume' : 'replaced',
      pty.incarnationId ?? null
    )
    if (args.manual) {
      args.manual.stopBegan = true
    }
    stopAttempted = true
    try {
      stopped = (await ptyController.stopAndWait?.(pty.ptyId)) === true
      if (stopped) {
        args.worker?.stopped()
      }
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
      beforeStop: () => {
        const refusal = checkBeforeStop()
        if (refusal) {
          preStopRefusal = refusal
          throw new Error(refusal)
        }
      },
      stop: async () => {
        if (!(await runStop())) {
          throw new Error(preStopRefusal ?? 'stop_failed')
        }
      },
      hasStopResult: () => stopped
    })
    releaseCodexRestart = prepared.release
    return stopped ? okResult(prepared.keptOldAccount) : fail(preStopRefusal ?? 'stop_failed')
  } catch {
    return fail(
      stopped ? 'create_failed' : (preStopRefusal ?? (stopAttempted ? 'stop_failed' : 'busy'))
    )
  }
}
