import type {
  AiVaultPrepareSessionResumeArgs,
  AiVaultPrepareSessionResumeResult
} from '../../../../shared/ai-vault/resume/ai-vault-resume-preparation'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import type { CodexRuntimeHomeService } from '../../../codex-accounts/runtime-home-service'
import { getSystemCodexHomePath } from '../../configuration/homes/codex-home-paths'
import { prepareLegacySharedCodexSessionResume } from './codex-legacy-session-resume'
import {
  resolveTrustedCodexSessionResumeHome,
  trustedCodexResumeHomes
} from './codex-session-resume-home'
import type { CodexSessionResumeInspection } from './codex-session-resume-coordinator'
import type { CodexSessionResumeOwnership } from '../../../../shared/agent-session/lifecycle/codex-session-resume-ownership'

type CodexAiVaultRuntimeHome = Pick<
  CodexRuntimeHomeService,
  | 'isHostSystemDefaultRealHomeSelected'
  | 'resolveSelectedHostAccountCodexHomePathForResume'
  | 'getHostCodexHomePathsForSessionDiscovery'
>

type CodexAiVaultResumeOptions = {
  runtimeHome: CodexAiVaultRuntimeHome | null
  systemCodexHomePath: string | undefined
  /** Readies a home a pane will pin as CODEX_HOME instead of the selected account's. */
  preparePinnedLaunchHome: (home: string) => Promise<void>
  inspectOwnership?: (args: CodexSessionResumeInspection) => Promise<CodexSessionResumeOwnership>
}

export type NativeCodexResumePreparation = (
  args: AiVaultPrepareSessionResumeArgs,
  nativeSystemHomePath?: string
) => Promise<AiVaultPrepareSessionResumeResult>

/** Native adoption supplies its execution target; History keeps its configured storage target. */
export function codexAiVaultSessionResumePreparation(
  getOptions: () => CodexAiVaultResumeOptions
): NativeCodexResumePreparation {
  return (args, nativeSystemHomePath) => {
    const options = getOptions()
    return prepareCodexAiVaultSessionResume(args, {
      ...options,
      systemCodexHomePath: nativeSystemHomePath ?? options.systemCodexHomePath
    })
  }
}

/** Keeps window and serve AI Vault resumes behind the same refusing account-home gate. */
export async function prepareCodexAiVaultSessionResume(
  args: AiVaultPrepareSessionResumeArgs,
  options: CodexAiVaultResumeOptions
): Promise<AiVaultPrepareSessionResumeResult> {
  const result = await prepareLegacySharedCodexSessionResume(args, {
    isHostSystemDefaultRealHomeSelected: () =>
      options.runtimeHome?.isHostSystemDefaultRealHomeSelected() === true,
    getSelectedHostAccountCodexHomePath: () =>
      options.runtimeHome?.resolveSelectedHostAccountCodexHomePathForResume() ?? null,
    systemCodexHomePath: options.systemCodexHomePath
  })
  if (
    args.agent === 'codex' &&
    !args.fork &&
    args.sessionId &&
    options.inspectOwnership &&
    args.executionHostId === LOCAL_EXECUTION_HOST_ID &&
    !parseWslUncPath(args.filePath)
  ) {
    const sourceHome = options.runtimeHome
      ? await resolveTrustedCodexSessionResumeHome({
          transcriptPath: args.filePath,
          trustedCodexHomes: trustedCodexResumeHomes(
            options.runtimeHome,
            options.systemCodexHomePath ?? getSystemCodexHomePath()
          )
        })
      : null
    if (sourceHome) {
      const codexHome =
        result.substituteCodexHome ??
        (result.useRealCodexHome
          ? (options.systemCodexHomePath ?? getSystemCodexHomePath())
          : sourceHome)
      return {
        ...result,
        ownership: await options.inspectOwnership({
          codexHome,
          providerSession: { key: 'session_id', id: args.sessionId, transcriptPath: args.filePath }
        })
      }
    }
  }
  // Forks have no provider session to trigger spawn-time setup; ready retained row homes here.
  if (args.fork && !result.useRealCodexHome && !result.substituteCodexHome) {
    try {
      await readyForkLaunchHome(args, options)
    } catch (error) {
      // Why: hook setup is best-effort; the fork still launches without it.
      console.warn('[codex-ai-vault-resume] could not ready the fork launch home:', error)
    }
  }
  return result
}

async function readyForkLaunchHome(
  args: AiVaultPrepareSessionResumeArgs,
  options: CodexAiVaultResumeOptions
): Promise<void> {
  if (
    !options.runtimeHome ||
    !args.codexHome ||
    args.executionHostId !== LOCAL_EXECUTION_HOST_ID ||
    parseWslUncPath(args.codexHome) !== null
  ) {
    return
  }
  // Only a home this host lists that holds this rollout: the proof a resume needs before it pins one.
  const home = await resolveTrustedCodexSessionResumeHome({
    transcriptPath: args.filePath,
    trustedCodexHomes: trustedCodexResumeHomes(options.runtimeHome, getSystemCodexHomePath())
  })
  if (
    home &&
    normalizeRuntimePathForComparison(home) === normalizeRuntimePathForComparison(args.codexHome)
  ) {
    await options.preparePinnedLaunchHome(home)
  }
}
