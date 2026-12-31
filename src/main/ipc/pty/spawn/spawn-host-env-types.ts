import type { AgentProviderSessionMetadata } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { CodexSessionResumePreparation } from '../../../codex/history/resume/codex-session-resume-home'
import type { CodexPaneAccountRecord } from '../../../codex/configuration/homes/codex-pane-account-registry-types'
import type { CodexAccountSelectionTarget } from '../../../../shared/agent-accounts/codex/codex-selection-lane'
import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import type {
  CodexResumeLaunch,
  PrepareCodexResumeHomeArgs,
  PreparedCodexResumeHome
} from '../../../pty/host-env/codex-resume'
import type { GetSelectedCodexHomePath } from '../../../pty/host-env/types'

export type PtySpawnCodexResumeDeps = {
  prepareCodexResumeHome: (args: PrepareCodexResumeHomeArgs) => PreparedCodexResumeHome | null
  resolveCodexResumeLaunch: (
    command: string | undefined,
    prepared: PreparedCodexResumeHome
  ) => Promise<CodexResumeLaunch>
  noCodexResumeLaunch: (command: string | undefined) => CodexResumeLaunch
  reconcileSharedRuntimeResumeHome: (
    resumeHome: Extract<CodexSessionResumePreparation, { outcome: 'resume' }>,
    resolveCurrent: () => string | null | Promise<string | null>
  ) => Promise<string>
  stripSequencedStartupResumeArgv: <T extends Record<string, string> | undefined>(
    env: T,
    launch: CodexResumeLaunch
  ) => T
}

export type PtySpawnHostEnv = {
  dataAccountId?: string
  dataAccountAttachOnly?: boolean
  codexResumeLaunch: CodexResumeLaunch
  launchCommand: string | undefined
  /** Environment before host injection; window commits report this snapshot. */
  baseEnv: Record<string, string> | undefined
  env: Record<string, string> | undefined
  selectedCodexHomePath: string | null
  /** Owner of the selected home, decided with it so a switch during the start cannot rename it. */
  codexLaunchAccount: CodexPaneAccountRecord | null
  codexResumeHomeSelected: boolean
  skipCodexHomeEnv: boolean
  stripInheritedOrcaCodexHome: boolean
  validateCodexResumeDispatch?: () => void
}

export type PtySpawnHostEnvArgs = {
  signal?: AbortSignal
  isRemote?: boolean
  savedCodexAccountId?: string
  savedRestore?: boolean
  launchAgent: TuiAgent | undefined
  command: string | undefined
  resumeProviderSession: AgentProviderSessionMetadata | undefined
  /** The lane's spawn env before Orca's host env. */
  env: Record<string, string> | undefined
  cwd: string | undefined
  shellOverride: string | undefined
  expectedWslDistro: string | null
  codexSelectionTarget: CodexAccountSelectionTarget
  /** An adopted stable pane launches nothing, so it gets no launch prep. */
  preAdopted: boolean
  /** Attach-only views never launch a new process. */
  attachOnlyView?: boolean
  /** A named-session request that may reattach to a live daemon PTY if it is still running. */
  reattachCandidate?: boolean
  isDaemonHostSpawn: boolean
  sessionId: string | undefined
  /** Only a launch whose caller named no session waits on a managed Codex login. */
  callerNamedSession: boolean
  /** A failed env build sweeps per-PTY state only for an id this request minted. */
  mintedSessionId: boolean
  /** An account-switch restart resumes onto the selected account; only the window has one. */
  resumeOnSelectedAccount: boolean
  /** Host accepts empty IDs without host env; window rejects them. */
  emptySessionIdSkipsHostEnv: boolean
  /** A restore no user act asked for (#35813): its prep must not start a stopped WSL distro. */
  wslPassiveRestore?: boolean
  requestedAgentTeamsPath: string | undefined
  provider: IPtyProvider
  deps: PtySpawnCodexResumeDeps & {
    runtime?: OrcaRuntimeService
    getSettings?: () => GlobalSettings | undefined
    getSelectedCodexHomePath?: GetSelectedCodexHomePath
  }
  mark?: (phase: string) => void
}
