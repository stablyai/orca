import type { AgentUsageLimitsPart } from '../../runtime/agent-session/agent-usage-limits-part'
import { launchAccountFencedError } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import type { StructuredCodexLaunchHomeInput } from '../../runtime/agent-session/environment/structured-agent-account-home'
import type { RuntimeAccountServices } from '../../runtime/agent-session/environment/runtime-account-services'
import type { Store } from '../../persistence/loading-store/store'
import type { RuntimeAccountController } from '../../runtime/agent-session/environment/runtime-account-controller'
import type {
  GetSelectedCodexHomePath,
  PrepareClaudeAuth,
  PrepareCodexSessionResume
} from '../../pty/host-env/types'
import type {
  AiVaultPrepareSessionResumeArgs,
  AiVaultPrepareSessionResumeResult
} from '../../../shared/ai-vault/resume/ai-vault-resume-preparation'
import type { ClaudeStatusLineRateLimits } from '../../../shared/agent-usage/rate-limits/claude-statusline-rate-limits'
import { resolveTuiAgentLaunchEnv } from '../../../shared/agent-launch/choices/tui-agent-launch-defaults'
import {
  createProviderAccountServices,
  type ProviderAccountStatusBarVisibilitySource
} from '../../providers/accounts/provider-account-services'
import type { desktopAccountOptions } from '../../providers/accounts/desktop-account-inputs'
import type { CodexRuntimeHomeService } from '../../codex-accounts/runtime-home-service'
import { createCodexRuntimeHomeLaunchPreparation } from '../../codex/configuration/homes/codex-runtime-home-launch-preparation'
import { createCodexSessionResumeLaunchPreparation } from '../../codex/history/resume/codex-session-resume-launch-preparation'
import { prepareCodexAiVaultSessionResume } from '../../codex/history/resume/codex-ai-vault-session-resume'
import { resolveHostCodexSessionSourceHome } from '../../codex/history/rollouts/codex-session-source-home'
import { resolveHostAgentBaseEnvironment } from '../../runtime/agent-session/environment/structured-agent-shell-environment'
import { isWslHostOrcadProcess } from '../../wsl/filesystem/wsl-guest-windows-drive-path'
import type { BackendServiceCleanup } from '../../backend/service-composition'

type StructuredLaunchInput = StructuredCodexLaunchHomeInput

type OrcadAccountServices = {
  services: RuntimeAccountServices
  claudeRuntimeAuth: ReturnType<typeof createProviderAccountServices>['claudeRuntimeAuth']
  codexRuntimeHome: CodexRuntimeHomeService
  prepareCodexHome: ReturnType<typeof createCodexRuntimeHomeLaunchPreparation>
  /** A terminal's Codex home: a pin saved on this host, else the client's, else the host's. */
  prepareCodexTerminalHome: GetSelectedCodexHomePath
  prepareClaudeAuth: PrepareClaudeAuth
  /** Pin auto-resume to the account home that recorded the session. */
  prepareCodexSessionResume: PrepareCodexSessionResume
  runtimeDeps: {
    prepareClaudeAuth: PrepareClaudeAuth
    prepareCodexStructuredLaunch: (input: StructuredLaunchInput) => Promise<string | null>
    resolveCodexStructuredLaunchHome: (
      input: StructuredLaunchInput
    ) => string | null | Promise<string | null>
    prepareCodexCatalogProbeHome: (homePath: string) => boolean | void | Promise<boolean | void>
    prepareAiVaultSessionResume: (
      args: AiVaultPrepareSessionResumeArgs
    ) => Promise<AiVaultPrepareSessionResumeResult>
  }
  listCodexSessionHomes: () => string[]
  attachToRuntime: (runtime: {
    parts: {
      host: {
        accounts: Pick<RuntimeAccountController, 'setServices' | 'setCommitMessageAgentEnvironment'>
      }
      usageLimits: Pick<AgentUsageLimitsPart, 'getAutomaticSwitchRuntime'>
    }
  }) => void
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
    readLaunchHome: (launchEnv?: NodeJS.ProcessEnv) => string | null | Promise<string | null>
  }
  desktopOptions?: ReturnType<typeof desktopAccountOptions>
  statusBarVisibility?: ProviderAccountStatusBarVisibilitySource
  isWslHost?: () => boolean
}): OrcadAccountServices | null {
  if ((args.isWslHost ?? isWslHostOrcadProcess)()) {
    return null
  }
  const { store, clientCodexHomes } = args
  const services = createProviderAccountServices(store, {
    ...args.desktopOptions,
    resolveBaseEnvironment: () => resolveHostAgentBaseEnvironment(store.getSettings()),
    setClaudeStatusLineListener: args.setClaudeStatusLineListener,
    statusBarVisibility: args.statusBarVisibility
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
  let usageLimits: Pick<AgentUsageLimitsPart, 'getAutomaticSwitchRuntime'> | null = null
  const resumeLaunch = createCodexSessionResumeLaunchPreparation({
    getRuntimeHome: () => codexRuntimeHome,
    getSettings: () => store.getSettings(),
    getRateLimits: () => services.rateLimits,
    advanceBlockedSelection: async (input) =>
      (await usageLimits
        ?.getAutomaticSwitchRuntime()
        .adapters.get('codex')
        ?.advanceBlockedSelectionForResume?.(input)) ?? false
  })
  const accountServices: RuntimeAccountServices = {
    claudeAccounts: services.claudeAccounts,
    codexAccounts: services.codexAccounts,
    rateLimits: services.rateLimits
  }
  return {
    services: accountServices,
    claudeRuntimeAuth: services.claudeRuntimeAuth,
    codexRuntimeHome,
    prepareCodexHome,
    prepareCodexTerminalHome: async (target, launchEnv, context) =>
      (codexRuntimeHome.hasHostAccountPin(target)
        ? null
        : await clientCodexHomes.selectLaunchHome(target, launchEnv, context)) ??
      prepareCodexHome(target, launchEnv, context),
    prepareClaudeAuth,
    // Client-owned sessions live outside the host’s trusted home list.
    prepareCodexSessionResume: async (resumeArgs) =>
      (await clientCodexHomes.readLaunchHome(resumeArgs.launchEnv))
        ? null
        : resumeLaunch.prepareCodexSessionResumeForLaunch(resumeArgs),
    runtimeDeps: {
      prepareClaudeAuth,
      // An explicit target wins; otherwise a pin saved on this host wins over the client's selection.
      prepareCodexStructuredLaunch: async ({
        launchEnv,
        worktreeId,
        targetAccount,
        ...context
      }) => {
        if (targetAccount) {
          if (await clientCodexHomes.readLaunchHome(launchEnv)) {
            throw launchAccountFencedError()
          }
          return prepareCodexHome(undefined, launchEnv, context, targetAccount)
        }
        if (codexRuntimeHome.hasHostAccountPin({ worktreeId })) {
          return prepareCodexHome({ worktreeId }, launchEnv, context)
        }
        const { assertHome, reusePreparedLaunch } = context
        return (
          (await clientCodexHomes.selectLaunchHome(undefined, launchEnv, {
            assertHome,
            reusePreparedLaunch
          })) ?? prepareCodexHome({ worktreeId }, launchEnv, context)
        )
      },
      resolveCodexStructuredLaunchHome: ({ launchEnv, worktreeId }) => {
        if (codexRuntimeHome.hasHostAccountPin({ worktreeId })) {
          return codexRuntimeHome.resolveHostCodexHomePathForLaunchReadOnlyNonBlocking(launchEnv, {
            worktreeId
          })
        }
        const clientHome = clientCodexHomes.readLaunchHome(launchEnv)
        if (clientHome instanceof Promise) {
          return clientHome.then(
            (resolved) =>
              resolved ??
              codexRuntimeHome.resolveHostCodexHomePathForLaunchReadOnlyNonBlocking(launchEnv)
          )
        }
        return (
          clientHome ??
          codexRuntimeHome.resolveHostCodexHomePathForLaunchReadOnlyNonBlocking(launchEnv)
        )
      },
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
      usageLimits = runtime.parts.usageLimits
      runtime.parts.host.accounts.setServices(accountServices)
      runtime.parts.host.accounts.setCommitMessageAgentEnvironment({
        prepareForCodexLaunch: prepareCodexHome,
        prepareForClaudeLaunch: prepareClaudeAuth,
        resolveBaseEnvironment: () => resolveHostAgentBaseEnvironment(store.getSettings())
      })
    }
  }
}
