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

export {
  armRuntimeCodexAccountRestart,
  markRuntimeWindowsFallbackSpawn,
  takeRuntimeCodexAccountRestart,
  takeRuntimeWindowsFallbackSpawn,
  type RuntimeCodexRestartEntry
} from './codex-restart-state'

const windowsFallbackLockProvenPtyIds = new Set<string>()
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
  stop: () => Promise<void>
  hasStopResult: () => boolean
}): Promise<{ prepared: PreparedCodexResumeHome | null; keptOldAccount?: boolean } | null> {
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
    return { keptOldAccount: true as const, prepared: fallback }
  }
  try {
    const resolved = prepared ? await prepared.preparation : null
    if (!prepared || resolved?.outcome !== 'resume' || !args.hasStopResult()) {
      if (stopStarted && args.hasStopResult()) {
        return await fallbackOldSession()
      }
      throw new Error(CODEX_WINDOWS_RESTART_KEPT_RUNNING)
    }
    return { prepared, ...(resolved.windowsRestartKeptOldAccount && { keptOldAccount: true }) }
  } catch (error) {
    if (stopStarted && args.hasStopResult()) {
      return await fallbackOldSession()
    }
    throw error instanceof Error && error.message === CODEX_WINDOWS_RESTART_UNAVAILABLE
      ? new Error(CODEX_WINDOWS_RESTART_KEPT_RUNNING)
      : error
  }
}
