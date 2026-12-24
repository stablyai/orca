import { dropAgentResumeArgvFromCommand } from '../../../../shared/agent-launch/startup/agent-resume-argv-drop'
import {
  normalizeAgentProviderSession,
  type AgentProviderSessionMetadata
} from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import {
  getSystemCodexHomePath,
  resolveOrcaManagedCodexHomePath
} from '../../../codex/configuration/homes/codex-home-paths'
import type { CodexPaneHomeRoute } from '../../../codex/configuration/homes/codex-pane-account-registry-types'
import { peekCodexPaneAccount } from '../../../codex/configuration/homes/codex-pane-account-registry'
import { THREAD_LOCK_NAME } from '../../../codex/history/shared-store/codex-thread-lock-probe-scripts'
import { codexHomePathsEqual } from './codex-home'
import {
  CODEX_WINDOWS_RESTART_UNAVAILABLE,
  type PrepareCodexResumeHomeArgs,
  type PreparedCodexResumeHome
} from './codex-resume'

export type WindowsExitedCodexRestart = {
  replacesPtyId: string
  wsl: boolean
  homeRoute?: CodexPaneHomeRoute
  originalHomePaths?: readonly string[]
  providerSession?: AgentProviderSessionMetadata
}
export type CodexManagedAccountsSettings = {
  codexManagedAccounts?: GlobalSettings['codexManagedAccounts']
}

/** Capture the pane's route before its exit erases the Codex pane account record. */
export function captureWindowsExitedCodexRestart(args: {
  replacesPtyId: string
  isWsl: boolean | null
  wslDistro: string | null
  settings: CodexManagedAccountsSettings | undefined
  providerSession: AgentProviderSessionMetadata | undefined
}): WindowsExitedCodexRestart {
  // Layout application warms the registry before the synchronous restart stop captures attribution.
  const record = peekCodexPaneAccount(args.replacesPtyId)
  const wsl =
    args.isWsl === true ||
    args.wslDistro !== null ||
    record?.selectionKey.startsWith('wsl:') === true
  const originalHomePaths = wsl ? undefined : codexRestartOriginalHomePaths(record, args.settings)
  return {
    replacesPtyId: args.replacesPtyId,
    wsl,
    ...(record?.homeRoute ? { homeRoute: record.homeRoute } : {}),
    ...(originalHomePaths?.length ? { originalHomePaths } : {}),
    ...(args.providerSession ? { providerSession: args.providerSession } : {})
  }
}

function codexRestartOriginalHomePaths(
  record: { homeRoute?: CodexPaneHomeRoute; accountId?: string | null } | null | undefined,
  settings: CodexManagedAccountsSettings | undefined
): string[] | undefined {
  if (!record?.homeRoute) {
    return undefined
  }
  if (record.homeRoute === 'real-home') {
    return [getSystemCodexHomePath()]
  }
  if (record.homeRoute === 'shared-home') {
    return [resolveOrcaManagedCodexHomePath()]
  }
  if (record.homeRoute !== 'account-home' || !record.accountId) {
    return undefined
  }
  const account = settings?.codexManagedAccounts?.find(
    (candidate) => candidate.id === record.accountId
  )
  return account?.managedHomePath ? [account.managedHomePath] : undefined
}

export function isWindowsCodexRestartFallbackOldAccount(args: {
  homeRoute?: CodexPaneHomeRoute
  originalHomePaths?: readonly string[]
  accountId?: string | null
  settings?: CodexManagedAccountsSettings
  effectiveCodexHomePath: string
}): boolean {
  const homes = args.originalHomePaths?.length
    ? args.originalHomePaths
    : codexRestartOriginalHomePaths(args, args.settings)
  return homes?.some((home) => codexHomePathsEqual(home, args.effectiveCodexHomePath)) === true
}

type ResumedPreparation = Extract<
  Awaited<PreparedCodexResumeHome['preparation']>,
  { outcome: 'resume' }
>

export type WindowsCodexRestartAfterExitResult = {
  prepared: PreparedCodexResumeHome
  keptOldAccount?: boolean
  releaseWindowsWriterHold?: () => Promise<void>
}

function resumedPreparationWithoutLockProof(
  providerSession: AgentProviderSessionMetadata,
  resolved: ResumedPreparation
): PreparedCodexResumeHome {
  const { windowsRestartKeptOldAccount: _notLockProven, ...cleaned } = resolved
  return { providerSession, preparation: Promise.resolve(cleaned) }
}

/** Main's layout restart certified the old PTY exit; prepare a locked move or keep its account. */
export async function prepareWindowsCodexAccountRestartAfterExit(args: {
  restart: WindowsExitedCodexRestart
  resumeProviderSession: AgentProviderSessionMetadata | undefined
  command: string | undefined
  launchEnv?: NodeJS.ProcessEnv
  shareHistoryAcrossAccounts: boolean
  settings?: CodexManagedAccountsSettings
  prepareCodexResumeHome: (args: PrepareCodexResumeHomeArgs) => PreparedCodexResumeHome | null
}): Promise<WindowsCodexRestartAfterExitResult | null> {
  if (process.platform !== 'win32' || !args.shareHistoryAcrossAccounts || args.restart.wsl) {
    return null
  }
  const providerSession = normalizeAgentProviderSession(
    args.resumeProviderSession ?? args.restart.providerSession
  )
  if (!providerSession) {
    return null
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
  const fallbackOldSession = async (): Promise<WindowsCodexRestartAfterExitResult> => {
    const fallback = prepareHome(false)
    const resolved = fallback ? await fallback.preparation : null
    if (!fallback || resolved?.outcome !== 'resume') {
      throw new Error(CODEX_WINDOWS_RESTART_UNAVAILABLE)
    }
    const keptOldAccount = isWindowsCodexRestartFallbackOldAccount({
      ...args.restart,
      settings: args.settings,
      effectiveCodexHomePath: resolved.codexHomePath
    })
    return {
      prepared: resumedPreparationWithoutLockProof(fallback.providerSession, resolved),
      ...(keptOldAccount ? { keptOldAccount: true as const } : {})
    }
  }
  try {
    if (
      !providerSession.transcriptPath ||
      !THREAD_LOCK_NAME.test(`${providerSession.id}.lock`) ||
      !args.command ||
      dropAgentResumeArgvFromCommand({ command: args.command, agent: 'codex', providerSession })
        .status !== 'dropped'
    ) {
      return await fallbackOldSession()
    }
    const prepared = prepareHome(true, {
      ptyId: args.restart.replacesPtyId,
      ...(args.restart.homeRoute && { homeRoute: args.restart.homeRoute }),
      ...(args.restart.originalHomePaths?.length && {
        originalHomePaths: args.restart.originalHomePaths
      }),
      certifiedExited: true,
      stop: async () => {}
    })
    const resolved = prepared ? await prepared.preparation : null
    if (prepared && resolved?.outcome === 'fresh') {
      // Unverifiable resumes refuse the account move but keep the launcher's fresh-start recovery.
      return { prepared }
    }
    if (!prepared || resolved?.outcome !== 'resume') {
      return await fallbackOldSession()
    }
    const keptOldAccount = resolved.windowsRestartKeptOldAccount === true
    const releaseWindowsWriterHold = resolved.releaseWindowsWriterHold
    return {
      prepared: resumedPreparationWithoutLockProof(prepared.providerSession, resolved),
      ...(keptOldAccount ? { keptOldAccount: true as const } : {}),
      ...(releaseWindowsWriterHold ? { releaseWindowsWriterHold } : {})
    }
  } catch {
    return await fallbackOldSession()
  }
}
