import { parsePaneKey } from '../../../shared/workspace-layout/stable-pane-id'
import { dropAgentResumeArgvFromCommand } from '../../../shared/agent-launch/startup/agent-resume-argv-drop'
import {
  normalizeAgentProviderSession,
  type AgentProviderSessionMetadata
} from '../../../shared/agent-session/lifecycle/agent-session-resume'
import { readCodexPaneAccount } from '../../codex/configuration/homes/codex-pane-account-registry'
import { THREAD_LOCK_NAME } from '../../codex/history/shared-store/codex-thread-lock-probe-scripts'
import type { RuntimePtyController } from '../../runtime/terminal/lifecycle/runtime-pty-controller-contract'
import { ptyIncarnationById } from '../../providers/pty/ownership-state'
import { tryGetProviderForPty } from '../../providers/pty/registry'
import {
  CODEX_WINDOWS_RESTART_KEPT_RUNNING,
  CODEX_WINDOWS_RESTART_UNAVAILABLE,
  type PrepareCodexResumeHomeArgs,
  type PreparedCodexResumeHome
} from './codex-resume'
export type RuntimeCodexRestartEntry = {
  resumeOnSelectedAccount: boolean
  prepared?: PreparedCodexResumeHome | null
}
const windowsFallbackLockProvenPtyIds = new Set<string>()
const pendingRuntimeCodexAccountRestarts = new Map<string, RuntimeCodexRestartEntry>()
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
  pinDestination?: boolean
  beforeStop?: () => void
  stop: () => Promise<void>
  hasStopResult: () => boolean
}): Promise<{
  prepared: PreparedCodexResumeHome | null
  keptOldAccount?: boolean
  transcriptPath?: string
} | null> {
  let stopStarted = false
  const runStop = async () => {
    stopStarted = true
    await args.stop()
  }
  const providerSession = normalizeAgentProviderSession(args.resumeProviderSession)
  const owner =
    (process.platform === 'win32' || args.pinDestination) &&
    args.shareHistoryAcrossAccounts &&
    providerSession
      ? await readCodexRestartOwner(args.replacesPtyId)
      : null
  if (!owner || owner.wsl || !providerSession) {
    await runStop()
    return null
  }
  if (
    (process.platform === 'win32' && !providerSession.transcriptPath) ||
    !THREAD_LOCK_NAME.test(`${providerSession.id}.lock`) ||
    !args.command ||
    dropAgentResumeArgvFromCommand({ command: args.command, agent: 'codex', providerSession })
      .status !== 'dropped'
  ) {
    throw new Error(CODEX_WINDOWS_RESTART_KEPT_RUNNING)
  }
  let fallbackSession = providerSession
  let canMove: (() => boolean) | undefined
  const prepareHome = (
    useSelectedAccount: boolean,
    accountRestart?: PrepareCodexResumeHomeArgs['accountRestart']
  ) =>
    args.prepareCodexResumeHome({
      launchAgent: 'codex',
      providerSession: fallbackSession,
      target: { runtime: 'host' },
      launchEnv: args.launchEnv,
      useSelectedAccount,
      ...(accountRestart && { accountRestart })
    })
  if (args.pinDestination) {
    args.beforeStop?.()
  }
  const prepared = prepareHome(true, {
    ptyId: args.replacesPtyId,
    homeRoute: owner.record?.homeRoute,
    pinDestination: args.pinDestination,
    allowIdlePreStopCheck: windowsFallbackLockProvenPtyIds.has(args.replacesPtyId),
    stop: async (fallbackPath, canMoveOnFailure) => {
      canMove = canMoveOnFailure
      if (fallbackPath) {
        fallbackSession = { ...providerSession, transcriptPath: fallbackPath }
      }
      if (!owner.isCurrent()) {
        throw new Error('terminal_pane_owner_changed')
      }
      args.beforeStop?.()
      windowsFallbackLockProvenPtyIds.delete(args.replacesPtyId)
      await runStop()
    }
  })
  const fallbackOldSession = async () => {
    const useNextAccount = canMove?.() ?? false
    const fallback = prepareHome(useNextAccount)
    const fallbackResolved = fallback ? await fallback.preparation : null
    if (!fallback || fallbackResolved?.outcome !== 'resume') {
      throw new Error(CODEX_WINDOWS_RESTART_UNAVAILABLE)
    }
    return {
      keptOldAccount: !useNextAccount,
      prepared: fallback,
      ...(fallbackResolved.transcriptPath && { transcriptPath: fallbackResolved.transcriptPath })
    }
  }
  try {
    const resolved = prepared ? await prepared.preparation : null
    if (!prepared || resolved?.outcome !== 'resume' || !args.hasStopResult()) {
      if (stopStarted && args.hasStopResult()) {
        return await fallbackOldSession()
      }
      throw new Error(CODEX_WINDOWS_RESTART_KEPT_RUNNING)
    }
    return {
      prepared,
      ...(!resolved.windowsRestartKeptOldAccount &&
        resolved.transcriptPath && { transcriptPath: resolved.transcriptPath }),
      ...(resolved.windowsRestartKeptOldAccount && { keptOldAccount: true })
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
  onHold?: (reason: 'superseded') => void
  worker?: { dispatched: boolean; acquire: () => boolean; stopped: () => void }
  manual?: { stopBegan: boolean }
  pinDestination?: boolean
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
  const fail = (
    refusal: Refusal | 'busy' | 'stop_failed' | 'create_failed' | 'account_preparation_failed'
  ) => ({
    ok: false as const,
    refusal,
    stopped,
    release
  })
  const okResult = (keptOldAccount?: boolean, transcriptPath?: string) => ({
    ok: true as const,
    stopped: true as const,
    ...(keptOldAccount && { keptOldAccount: true as const }),
    ...(transcriptPath && { transcriptPath }),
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
      args.onHold?.('superseded')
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
      pinDestination: args.pinDestination,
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
    return stopped
      ? okResult(prepared.keptOldAccount, prepared.transcriptPath)
      : fail(preStopRefusal ?? 'stop_failed')
  } catch {
    const refusal = args.pinDestination ? 'account_preparation_failed' : 'busy'
    return fail(
      stopped ? 'create_failed' : (preStopRefusal ?? (stopAttempted ? 'stop_failed' : refusal))
    )
  }
}
