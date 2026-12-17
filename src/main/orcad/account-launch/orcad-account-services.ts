import type { Store } from '../../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type {
  GetSelectedCodexHomePath,
  PrepareClaudeAuth,
  PrepareCodexSessionResume
} from '../../ipc/pty/host-env/types'
import type {
  AiVaultPrepareSessionResumeArgs,
  AiVaultPrepareSessionResumeResult
} from '../../../shared/ai-vault/resume/ai-vault-resume-preparation'
import type { ClaudeStatusLineRateLimits } from '../../../shared/agent-usage/rate-limits/claude-statusline-rate-limits'
import { resolveTuiAgentLaunchEnv } from '../../../shared/agent-launch/choices/tui-agent-launch-defaults'
import { createProviderAccountServices } from '../../providers/accounts/provider-account-services'
import { createCodexRuntimeHomeLaunchPreparation } from '../../codex/configuration/homes/codex-runtime-home-launch-preparation'
import { createCodexSessionResumeLaunchPreparation } from '../../codex/history/resume/codex-session-resume-launch-preparation'
import { prepareCodexAiVaultSessionResume } from '../../codex/history/resume/codex-ai-vault-session-resume'
import { resolveHostCodexSessionSourceHome } from '../../codex/history/rollouts/codex-session-source-home'
import { resolveHostAgentBaseEnvironment } from '../../runtime/agent-session/environment/structured-agent-shell-environment'
import { isWslHostOrcadProcess } from '../../wsl/filesystem/wsl-guest-windows-drive-path'
import type { BackendServiceCleanup } from '../../backend/service-composition'

type StructuredLaunchInput = {
  launchEnv: NodeJS.ProcessEnv
  pollWindowsSandboxMarker?: boolean
  targetAccountId?: string | null
}

type OrcadAccountServices = {
  prepareCodexHome: ReturnType<typeof createCodexRuntimeHomeLaunchPreparation>
  prepareClaudeAuth: PrepareClaudeAuth
  /** Pin auto-resume to the account home that recorded the session. */
  prepareCodexSessionResume: PrepareCodexSessionResume
  runtimeDeps: {
    prepareCodexStructuredLaunch: (input: StructuredLaunchInput) => Promise<string | null>
    resolveCodexStructuredLaunchHome: (input: StructuredLaunchInput) => string | null
    prepareCodexCatalogProbeHome: (homePath: string) => void | Promise<void>
    prepareAiVaultSessionResume: (
      args: AiVaultPrepareSessionResumeArgs
    ) => Promise<AiVaultPrepareSessionResumeResult>
  }
  listCodexSessionHomes: () => string[]
  attachToRuntime: (
    runtime: Pick<
      OrcaRuntimeService,
      | 'setAccountServices'
      | 'setCommitMessageAgentEnvironmentResolvers'
      | 'getAutomaticSwitchRuntime'
    >
  ) => void
}

/** WSL accounts remain desktop-owned, including pushed CODEX_HOME and structured launch selection. */
export function createOrcadAccountServices(args: {
  store: Store
  setClaudeStatusLineListener: (
    listener: ((event: ClaudeStatusLineRateLimits) => void) | null
  ) => void
  registerCleanup: (cleanup: BackendServiceCleanup) => void
  /** Client-provided account homes override host selection, as for PTYs. */
  clientCodexHomes: {
    selectLaunchHome: GetSelectedCodexHomePath
    readLaunchHome: (launchEnv?: NodeJS.ProcessEnv) => string | null
  }
  isWslHost?: () => boolean
}): OrcadAccountServices | null {
  if ((args.isWslHost ?? isWslHostOrcadProcess)()) {
    return null
  }
  const { store, clientCodexHomes } = args
  const services = createProviderAccountServices(store, {
    setClaudeStatusLineListener: args.setClaudeStatusLineListener
  })
  args.registerCleanup(() => {
    services.rateLimits.stop()
    args.setClaudeStatusLineListener(null)
  })
  const { codexRuntimeHome } = services
  const prepareCodexHome = createCodexRuntimeHomeLaunchPreparation({
    getRuntimeHome: () => codexRuntimeHome,
    getSettings: () => store.getSettings()
  })
  const prepareClaudeAuth: PrepareClaudeAuth = (target) =>
    services.claudeRuntimeAuth.prepareForClaudeLaunch(target)
  let attachedRuntime: Pick<OrcaRuntimeService, 'getAutomaticSwitchRuntime'> | null = null
  const resumeLaunch = createCodexSessionResumeLaunchPreparation({
    getRuntimeHome: () => codexRuntimeHome,
    getSettings: () => store.getSettings(),
    getRateLimits: () => services.rateLimits,
    advanceBlockedSelection: async (input) =>
      (await attachedRuntime
        ?.getAutomaticSwitchRuntime()
        .adapters.get('codex')
        ?.advanceBlockedSelectionForResume?.(input)) ?? false
  })
  return {
    prepareCodexHome,
    prepareClaudeAuth,
    // Client-owned sessions live outside the host’s trusted home list.
    prepareCodexSessionResume: async (resumeArgs) =>
      clientCodexHomes.readLaunchHome(resumeArgs.launchEnv)
        ? null
        : resumeLaunch.prepareCodexSessionResumeForLaunch(resumeArgs),
    runtimeDeps: {
      prepareCodexStructuredLaunch: async ({
        launchEnv,
        pollWindowsSandboxMarker,
        targetAccountId
      }) => {
        if (targetAccountId !== undefined) {
          if (clientCodexHomes.readLaunchHome(launchEnv)) {
            throw new Error(
              'Explicit Codex account target is unsupported with client-provided Codex home.'
            )
          }
          return prepareCodexHome(undefined, launchEnv, {
            ...(pollWindowsSandboxMarker === undefined ? {} : { pollWindowsSandboxMarker }),
            targetAccountId
          })
        }
        return (
          (await clientCodexHomes.selectLaunchHome(undefined, launchEnv)) ??
          prepareCodexHome(
            undefined,
            launchEnv,
            pollWindowsSandboxMarker === undefined ? undefined : { pollWindowsSandboxMarker }
          )
        )
      },
      resolveCodexStructuredLaunchHome: ({ launchEnv }) =>
        clientCodexHomes.readLaunchHome(launchEnv) ??
        codexRuntimeHome.resolveHostCodexHomePathForLaunchReadOnly(launchEnv),
      prepareCodexCatalogProbeHome: (homePath) =>
        codexRuntimeHome.prepareHostCodexHomeForReadOnlyAppServer(
          homePath,
          resolveTuiAgentLaunchEnv('codex', store.getSettings())
        ),
      prepareAiVaultSessionResume: (resumeArgs) =>
        prepareCodexAiVaultSessionResume(resumeArgs, {
          runtimeHome: codexRuntimeHome,
          systemCodexHomePath: resolveHostCodexSessionSourceHome(store.getSettings()),
          preparePinnedLaunchHome: (home) => resumeLaunch.prepareCodexPinnedLaunchHome(home)
        })
    },
    listCodexSessionHomes: () => codexRuntimeHome.getHostCodexHomePathsForSessionDiscovery(),
    attachToRuntime: (runtime) => {
      attachedRuntime = runtime
      runtime.setAccountServices({
        claudeAccounts: services.claudeAccounts,
        codexAccounts: services.codexAccounts,
        rateLimits: services.rateLimits
      })
      runtime.setCommitMessageAgentEnvironmentResolvers({
        prepareForCodexLaunch: prepareCodexHome,
        prepareForClaudeLaunch: prepareClaudeAuth,
        resolveBaseEnvironment: () => resolveHostAgentBaseEnvironment(store.getSettings())
      })
    }
  }
}
