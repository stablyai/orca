import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import {
  normalizeAgentProviderSession,
  type AgentProviderSessionMetadata
} from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import { SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV } from '../../../../shared/agent-launch/startup/setup-agent-sequencing'
import { dropAgentResumeArgvFromCommand } from '../../../../shared/agent-launch/startup/agent-resume-argv-drop'
import { POWERSHELL_PROGRAM_CALL_OPERATOR } from '../../../../shared/agent-launch/startup/powershell-call-operator'
import type { CodexAccountSelectionTarget } from '../../../../shared/agent-accounts/codex/codex-selection-lane'
import { dropUnverifiedCodexResumeArgv } from '../../../codex/history/resume/codex-unverified-resume-launch'
import type { CodexSessionResumePreparation } from '../../../codex/history/resume/codex-session-resume-home'
import { CODEX_RESUME_AUTH_UNAVAILABLE_MESSAGE, codexHomePathsEqual } from './codex-home'
import type { PrepareCodexSessionResume } from './types'

export const CODEX_WINDOWS_RESTART_UNAVAILABLE = 'codex_windows_shared_history_restart_unavailable'
export const CODEX_WINDOWS_RESTART_KEPT_RUNNING = `${CODEX_WINDOWS_RESTART_UNAVAILABLE}:kept`

export type CodexResumeLaunch = {
  codexResumeHome: Extract<CodexSessionResumePreparation, { outcome: 'resume' }> | null
  command: string | undefined
  notifyResumeUnavailable: boolean
  droppedResumeArgv: boolean
  providerSession: AgentProviderSessionMetadata | null
}

export type PreparedCodexResumeHome = {
  providerSession: AgentProviderSessionMetadata
  preparation: Promise<CodexSessionResumePreparation | null>
}

export type PrepareCodexResumeHomeArgs = {
  connectionId?: string | null
  launchAgent?: TuiAgent
  providerSession?: AgentProviderSessionMetadata
  target: CodexAccountSelectionTarget
  launchEnv?: NodeJS.ProcessEnv
  useSelectedAccount?: boolean
  restartProfileCheck?: Parameters<PrepareCodexSessionResume>[0]['restartProfileCheck']
  accountRestart?: Parameters<PrepareCodexSessionResume>[0]['accountRestart']
}

export function shouldSkipCodexResumePrep(args: {
  preAdopted: boolean
  launchAgent?: TuiAgent
  resumeProviderSession?: AgentProviderSessionMetadata
  attachOnlyView?: boolean
  reattachCandidate?: boolean
  sessionId?: string
  provider: {
    hasPty?: (id: string) => boolean
    probePtyLiveness?: (id: string) => Promise<boolean | null>
  }
}): boolean | Promise<boolean> {
  if (
    args.preAdopted ||
    args.attachOnlyView ||
    args.launchAgent !== 'codex' ||
    !args.resumeProviderSession
  ) {
    return true
  }
  if (!args.reattachCandidate || !args.sessionId) {
    return false
  }
  if (args.provider.hasPty?.(args.sessionId) === true) {
    return true
  }
  const probe = args.provider.probePtyLiveness?.(args.sessionId)
  return probe
    ? probe.then(
        (live) => live === true,
        () => false
      )
    : false
}

export function isLiveCodexReattach(args: {
  preAdopted: boolean
  launchAgent?: TuiAgent
  resumeProviderSession?: AgentProviderSessionMetadata
  attachOnlyView?: boolean
  reattachCandidate?: boolean
  sessionId?: string
  provider: {
    hasPty?: (id: string) => boolean
    probePtyLiveness?: (id: string) => Promise<boolean | null>
  }
}): boolean | Promise<boolean> {
  if (
    args.launchAgent !== 'codex' ||
    args.preAdopted ||
    args.attachOnlyView ||
    !args.reattachCandidate ||
    !args.sessionId
  ) {
    return false
  }
  if (args.provider.hasPty?.(args.sessionId) === true) {
    return true
  }
  const probe = args.provider.probePtyLiveness?.(args.sessionId)
  return probe
    ? probe.then(
        (live) => live === true,
        () => false
      )
    : false
}

export function bindCodexResumeDispatchValidator(
  codexResumeHome: Extract<CodexSessionResumePreparation, { outcome: 'resume' }> | null,
  selectedCodexHomePath: string | null
): (() => void) | undefined {
  const validate = codexResumeHome?.validateDispatch
  if (!validate) {
    return undefined
  }
  validate(selectedCodexHomePath)
  return () => validate(selectedCodexHomePath)
}

export function prepareCodexResumeHome(
  prepareCodexSessionResume: PrepareCodexSessionResume | undefined,
  args: PrepareCodexResumeHomeArgs
): PreparedCodexResumeHome | null {
  if (args.connectionId || args.launchAgent !== 'codex' || !prepareCodexSessionResume) {
    return null
  }
  const providerSession = normalizeAgentProviderSession(args.providerSession)
  if (!providerSession) {
    return null
  }
  return {
    providerSession,
    preparation: prepareCodexSessionResume({
      providerSession,
      target: args.target,
      launchEnv: args.launchEnv,
      accountRestart: args.accountRestart,
      restartProfileCheck: args.restartProfileCheck,
      ...(args.useSelectedAccount !== undefined
        ? { useSelectedAccount: args.useSelectedAccount }
        : {})
    })
  }
}

/** Keep non-Codex preparation synchronous: an extra await changes pane-reservation race ordering. */
export function noCodexResumeLaunch(command: string | undefined): CodexResumeLaunch {
  return {
    codexResumeHome: null,
    command,
    notifyResumeUnavailable: false,
    droppedResumeArgv: false,
    providerSession: null
  }
}

export function resolveCodexResumeLaunch(
  command: string | undefined,
  preparation: PreparedCodexResumeHome
): Promise<CodexResumeLaunch> {
  return preparation.preparation.then((prepared) => {
    const providerSession = preparation.providerSession
    if (prepared?.outcome !== 'fresh') {
      return {
        codexResumeHome: prepared ?? null,
        command,
        notifyResumeUnavailable: false,
        droppedResumeArgv: false,
        providerSession
      }
    }
    const dropped = dropUnverifiedCodexResumeArgv({
      command,
      providerSession,
      claimedCodexProvenance: prepared.claimedCodexProvenance
    })
    return {
      codexResumeHome: null,
      command: dropped.command,
      // Notify missing provenance too; only positively other-agent metadata can fail silently.
      notifyResumeUnavailable:
        dropped.droppedResumeArgv &&
        (prepared.claimedCodexProvenance || !providerSession.transcriptPath),
      droppedResumeArgv: dropped.droppedResumeArgv,
      providerSession
    }
  })
}

/** The fresh line a dropped resume runs, minus PowerShell's `&`, so any shell resumes the record. */
export function droppedCodexResumeAgentCommand(launch: CodexResumeLaunch): string | undefined {
  return launch.command?.replace(POWERSHELL_PROGRAM_CALL_OPERATOR, '')
}

export async function reconcileSharedRuntimeResumeHome(
  resumeHome: Extract<CodexSessionResumePreparation, { outcome: 'resume' }>,
  resolveCurrentHome: () => string | null | Promise<string | null>
): Promise<string> {
  if (!resumeHome.reconcileSharedRuntimeAuth) {
    return resumeHome.codexHomePath
  }
  const currentHome = await resolveCurrentHome()
  if (!codexHomePathsEqual(currentHome, resumeHome.codexHomePath)) {
    throw new Error(CODEX_RESUME_AUTH_UNAVAILABLE_MESSAGE)
  }
  return resumeHome.codexHomePath
}

/** Sequenced startup overrides the launch command and is evaluated by the wrapper; strip its resume arguments too. */
export function stripSequencedStartupResumeArgv<T extends Record<string, string> | undefined>(
  env: T,
  launch: CodexResumeLaunch
): T {
  const sequenced = env?.[SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV]
  if (!env || !sequenced || !launch.droppedResumeArgv || !launch.providerSession) {
    return env
  }
  const drop = dropAgentResumeArgvFromCommand({
    command: sequenced,
    agent: 'codex',
    providerSession: launch.providerSession
  })
  return drop.status === 'dropped'
    ? { ...env, [SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV]: drop.command }
    : env
}
