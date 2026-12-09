import { dropAgentResumeArgvFromCommand } from '../../../../shared/agent-launch/startup/agent-resume-argv-drop'
import {
  normalizeAgentProviderSession,
  type AgentProviderSessionMetadata
} from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import { readCodexPaneAccount } from '../../../codex/configuration/homes/codex-pane-account-registry'
import { THREAD_LOCK_NAME } from '../../../codex/history/shared-store/codex-thread-lock-probe-scripts'
import { ptyIncarnationById } from '../provider/ownership-state'
import { tryGetProviderForPty } from '../provider/registry'
import {
  CODEX_WINDOWS_RESTART_KEPT_RUNNING,
  CODEX_WINDOWS_RESTART_UNAVAILABLE,
  type PrepareCodexResumeHomeArgs,
  type PreparedCodexResumeHome
} from './codex-resume'

const windowsFallbackLockProvenPtyIds = new Set<string>()
const pendingRuntimeCodexAccountRestarts = new Map<
  string,
  { resumeOnSelectedAccount: boolean; prepared?: PreparedCodexResumeHome | null }
>()
const runtimeWindowsFallbackSpawns = new WeakSet<object>()

export function armRuntimeCodexAccountRestart(
  paneKey: string,
  entry: { resumeOnSelectedAccount: boolean; prepared?: PreparedCodexResumeHome | null }
): () => void {
  pendingRuntimeCodexAccountRestarts.set(paneKey, entry)
  return () => {
    if (pendingRuntimeCodexAccountRestarts.get(paneKey) === entry) {
      pendingRuntimeCodexAccountRestarts.delete(paneKey)
    }
  }
}

export function takeRuntimeCodexAccountRestart(paneKey: string | undefined) {
  const entry = paneKey ? pendingRuntimeCodexAccountRestarts.get(paneKey) : undefined
  if (entry && paneKey) {
    pendingRuntimeCodexAccountRestarts.delete(paneKey)
  }
  return entry
}

export const markRuntimeWindowsFallbackSpawn = (ctx: object): void => {
  runtimeWindowsFallbackSpawns.add(ctx)
}

export const takeRuntimeWindowsFallbackSpawn = (ctx: object): boolean =>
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
      : // Older panes can lack a record. Read launch facts their owner already has.
        provider?.hasProvenWslPty?.(ptyId, incarnation) === true)
  return { record, isCurrent, wsl }
}

/** Shared Windows Codex account-restart sequence: probe writer lock before stopping, then wait for
 *  release and prepare the target home (falling back to the old home if the stop already ran). */
export async function prepareWindowsCodexAccountRestart(args: {
  replacesPtyId: string
  resumeProviderSession: AgentProviderSessionMetadata | undefined
  command: string | undefined
  launchEnv?: NodeJS.ProcessEnv
  shareHistoryAcrossAccounts: boolean
  prepareCodexResumeHome: (args: PrepareCodexResumeHomeArgs) => PreparedCodexResumeHome | null
  beforeStop?: () => void
  stop: () => Promise<void>
  hasStopResult: () => boolean
}): Promise<{ prepared: PreparedCodexResumeHome | null; keptOldAccount?: boolean } | null> {
  let stopStarted = false
  const runStop = async () => {
    stopStarted = true
    await args.stop()
  }
  if (process.platform !== 'win32' || !args.shareHistoryAcrossAccounts) {
    await runStop()
    return null
  }
  const providerSession = normalizeAgentProviderSession(args.resumeProviderSession)
  if (!providerSession) {
    await runStop()
    return null
  }
  const owner = await readCodexRestartOwner(args.replacesPtyId)
  if (owner.wsl) {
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
  const prepared = args.prepareCodexResumeHome({
    launchAgent: 'codex',
    providerSession,
    target: { runtime: 'host' },
    launchEnv: args.launchEnv,
    useSelectedAccount: true,
    accountRestart: {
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
    }
  })
  const fallbackOldSession = (): {
    prepared: PreparedCodexResumeHome | null
    keptOldAccount: true
  } => ({
    keptOldAccount: true,
    prepared: args.prepareCodexResumeHome({
      launchAgent: 'codex',
      providerSession,
      target: { runtime: 'host' },
      launchEnv: args.launchEnv,
      useSelectedAccount: false
    })
  })
  let resolved: Awaited<PreparedCodexResumeHome['preparation']> = null
  try {
    resolved = prepared ? await prepared.preparation : null
    if (!prepared || resolved?.outcome !== 'resume' || !args.hasStopResult()) {
      if (stopStarted) {
        return fallbackOldSession()
      }
      throw new Error(CODEX_WINDOWS_RESTART_KEPT_RUNNING)
    }
  } catch (error) {
    if (stopStarted) {
      // The old PTY is already stopped: restart the old session instead of stranding a dead pane.
      return fallbackOldSession()
    }
    if (error instanceof Error && error.message === CODEX_WINDOWS_RESTART_UNAVAILABLE) {
      throw new Error(CODEX_WINDOWS_RESTART_KEPT_RUNNING)
    }
    throw error
  }
  return {
    prepared,
    ...(resolved.windowsRestartKeptOldAccount ? { keptOldAccount: true } : {})
  }
}

/** Runs `prepareCodexAccountRestart` when restarting a Codex pane onto the selected account,
 *  otherwise calls `stopOldPty` directly. Returns either a refusal or a cleanup callback. */
export async function stopAgentPaneWithOptionalCodexAccountPrep<Refusal extends string>(args: {
  ptyController: {
    claimStablePaneCreate?: (claim: {
      worktreeId: string
      connectionId: null
      tabId: string
      leafId: string
    }) => () => void
    stopAndWait?: (ptyId: string) => Promise<boolean>
    prepareCodexAccountRestart?: (args: {
      paneKey: string
      replacesPtyId: string
      resumeProviderSession: AgentProviderSessionMetadata | undefined
      command: string | undefined
      launchEnv?: NodeJS.ProcessEnv
      beforeStop?: () => void
      stop: () => Promise<void>
      hasStopResult: () => boolean
    }) => Promise<{ release: () => void; keptOldAccount?: boolean }>
  }
  useCodexAccountPrep: boolean
  intentionalPtyStops: {
    mark: (
      ptyId: string,
      reason: 'replaced-resume' | 'replaced',
      incarnationId: string | null
    ) => (stopped: boolean) => void
  }
  pty: { ptyId: string; worktreeId: string; incarnationId?: string | null }
  tabId: string
  leafId: string
  paneKey: string
  providerSession: AgentProviderSessionMetadata | null
  command: string | undefined
  launchEnv?: NodeJS.ProcessEnv
  checkBeforeStop: () => Refusal | null
}): Promise<
  | { ok: true; stopped: true; keptOldAccount?: boolean; release: () => void }
  | {
      ok: false
      refusal: Refusal | 'busy' | 'stop_failed' | 'create_failed'
      stopped: boolean
      release: () => void
    }
> {
  let preStopRefusal: Refusal | null = null
  let stopAttempted = false
  let stopped = false
  let releasePaneCreate: (() => void) | undefined
  let releaseCodexRestart: (() => void) | undefined
  const release = () => {
    releaseCodexRestart?.()
    releasePaneCreate?.()
  }
  const runStop = async () => {
    const refusal = args.checkBeforeStop()
    if (refusal) {
      preStopRefusal = refusal
      return false
    }
    releasePaneCreate = args.ptyController.claimStablePaneCreate?.({
      worktreeId: args.pty.worktreeId,
      connectionId: null,
      tabId: args.tabId,
      leafId: args.leafId
    })
    const settleStop = args.intentionalPtyStops.mark(
      args.pty.ptyId,
      args.providerSession ? 'replaced-resume' : 'replaced',
      args.pty.incarnationId ?? null
    )
    stopAttempted = true
    try {
      stopped = (await args.ptyController.stopAndWait?.(args.pty.ptyId)) === true
    } finally {
      settleStop(stopped)
    }
    return stopped
  }
  const initialRefusal = args.checkBeforeStop()
  if (initialRefusal) {
    return { ok: false, refusal: initialRefusal, stopped: false, release }
  }
  const prepare = args.useCodexAccountPrep
    ? args.ptyController.prepareCodexAccountRestart
    : undefined
  if (!prepare || !args.providerSession) {
    try {
      return (await runStop())
        ? { ok: true, stopped: true, release }
        : { ok: false, refusal: preStopRefusal ?? 'stop_failed', stopped: false, release }
    } catch (error) {
      release()
      throw error
    }
  }
  try {
    const prepared = await prepare({
      paneKey: args.paneKey,
      replacesPtyId: args.pty.ptyId,
      resumeProviderSession: args.providerSession,
      command: args.command,
      launchEnv: args.launchEnv,
      beforeStop: () => {
        const refusal = args.checkBeforeStop()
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
      ? {
          ok: true,
          stopped: true,
          ...(prepared.keptOldAccount ? { keptOldAccount: true } : {}),
          release
        }
      : { ok: false, refusal: preStopRefusal ?? 'stop_failed', stopped: false, release }
  } catch {
    return stopped
      ? { ok: false, refusal: 'create_failed', stopped: true, release }
      : {
          ok: false,
          refusal: preStopRefusal ?? (stopAttempted ? 'stop_failed' : 'busy'),
          stopped: false,
          release
        }
  }
}
