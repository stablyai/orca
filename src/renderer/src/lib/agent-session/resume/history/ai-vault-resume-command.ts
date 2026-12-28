import { assertAntigravityReferenceTarget } from './ai-vault-antigravity-reference-target'
import type { AiVaultSessionDragPayload } from '@/lib/agent-session/resume/history/ai-vault-session-drag'
import { resolveAiVaultResumeStartupShell } from '@/lib/agent-session/resume/history/ai-vault-resume-shell'
import {
  getAiVaultResumePlatform,
  type AiVaultResumePlatformState
} from '@/lib/agent-session/resume/history/ai-vault-resume-platform'
import {
  buildAiVaultLocalResumeStartup,
  type AiVaultResumeCommandSession,
  type AiVaultResumeHostShell,
  type AiVaultResumeLaunchSettings,
  type AiVaultResumeStartup
} from '../../../../../../shared/ai-vault/resume/ai-vault-resume-startup'
import {
  aiVaultSessionAfterResumePreparation,
  type AiVaultPrepareSessionResumeResult
} from '../../../../../../shared/ai-vault/resume/ai-vault-resume-preparation'
import {
  buildAiVaultRemoteResumeStartup,
  resolveAiVaultResumeHostShell
} from '../../../../../../shared/ai-vault/resume/ai-vault-resume-host-startup'
import { parseExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { readHostAgentStartupSettings } from '@/runtime/agent-launch-settings/agent-launch-settings-transport'
import { captureWebSessionIntentOwner } from '@/runtime/web-session-tabs-sync/identity/web-runtime-session-environment'

export type AiVaultResumeWorktreeArgs = {
  state: AiVaultResumePlatformState
  worktreeId?: string | null
  session: AiVaultResumeCommandSession
  commandOverride?: string | null
  agentArgs?: string
}

export function buildAiVaultResumeCopyCommandForWorktree(args: AiVaultResumeWorktreeArgs): string {
  // Copied lines run in unknown shells; env -u avoids fish_pid probing that aborts under set -u before agent launch (#14863).
  const clearEnvNames =
    args.session.agent === 'codex' && args.session.codexHome === null
      ? (['CODEX_HOME', 'ORCA_CODEX_HOME'] as const)
      : undefined
  return buildAiVaultResumeForWorktree(args, true, clearEnvNames).command
}

export function buildAiVaultResumeStartupForWorktree(
  args: AiVaultResumeWorktreeArgs
): AiVaultResumeStartup {
  return buildAiVaultResumeForWorktree(args, false)
}

export type AiVaultResumeLaunch = AiVaultResumeStartup & {
  /** For paired hosts that cannot build the resume themselves (before v1.4.151, or for some agents later). */
  hostStartup: (environmentId: string) => Promise<AiVaultResumeStartup>
}

export function buildAiVaultResumeLaunchForWorktree(
  args: AiVaultResumeWorktreeArgs
): AiVaultResumeLaunch {
  return {
    ...buildAiVaultResumeStartupForWorktree(args),
    hostStartup: async (environmentId) => {
      const settings = await readHostAgentStartupSettings(
        captureWebSessionIntentOwner(environmentId)
      )
      return settings
        ? buildAiVaultResumeFromSettings(
            { ...args, commandOverride: settings.agentCmdOverrides?.[args.session.agent] },
            settings,
            false
          )
        : buildAiVaultResumeForWorktree(args, false)
    }
  }
}

/** Rebuild with the host's prepared home or command; the prebuilt drag command has neither. null cwd means no cd; absent cwd is an older payload whose original directory cannot be recovered. */
export function buildAiVaultPreparedDropStartup(args: {
  state: AiVaultResumeWorktreeArgs['state']
  payload: Pick<
    AiVaultSessionDragPayload,
    | 'agent'
    | 'sessionId'
    | 'sessionCwd'
    | 'sessionExecutionHostId'
    | 'sessionFilePath'
    | 'codexHome'
  >
  prepared: AiVaultPrepareSessionResumeResult
  worktreeId: string
}): AiVaultResumeLaunch | null {
  if (args.payload.sessionCwd === undefined || !args.payload.sessionFilePath) {
    return null
  }
  return buildAiVaultResumeLaunchForWorktree({
    state: args.state,
    worktreeId: args.worktreeId,
    session: aiVaultSessionAfterResumePreparation(
      {
        agent: args.payload.agent,
        sessionId: args.payload.sessionId,
        cwd: args.payload.sessionCwd,
        codexHome: args.payload.codexHome ?? null,
        executionHostId: args.payload.sessionExecutionHostId,
        filePath: args.payload.sessionFilePath
      },
      args.prepared
    ),
    commandOverride: args.state.settings?.agentCmdOverrides?.[args.payload.agent]
  })
}

function buildAiVaultResumeForWorktree(
  args: AiVaultResumeWorktreeArgs,
  embedCwd: boolean,
  /** Copied lines strip env from the agent command; spawned startups use envToDelete. */
  clearEnvNames?: readonly string[]
): AiVaultResumeStartup {
  assertAntigravityReferenceTarget(args)
  const pairedHost = runsOnPairedHost(args, embedCwd)
  const commandOverride = pairedHost ? undefined : args.commandOverride
  const remote = buildAiVaultRemoteResumeStartup(args.session, commandOverride)
  if (remote) {
    return remote
  }
  return buildAiVaultResumeFromSettings(
    { ...args, commandOverride },
    pairedHost ? NO_LAUNCH_SETTINGS : args.state.settings,
    embedCwd,
    clearEnvNames
  )
}

/** This client's launch settings never apply on a paired host. */
const NO_LAUNCH_SETTINGS: AiVaultResumeLaunchSettings = { agentPermissionDefault: 'own' }

function runsOnPairedHost(args: AiVaultResumeWorktreeArgs, copied: boolean): boolean {
  // A copied line runs wherever the session lives; a launch runs where its workspace does.
  return copied
    ? parseExecutionHostId(args.session.executionHostId)?.kind === 'runtime'
    : runtimeEnvironmentIdOrLocalUnlessTwin(
        args.state,
        args.worktreeId ?? args.state.activeWorktreeId
      ) !== null
}

function buildAiVaultResumeFromSettings(
  args: AiVaultResumeWorktreeArgs,
  settings: AiVaultResumeLaunchSettings | null | undefined,
  embedCwd: boolean,
  clearEnvNames?: readonly string[]
): AiVaultResumeStartup {
  return buildAiVaultLocalResumeStartup({
    session: args.session,
    host: resolveAiVaultResumeHost(args),
    settings,
    commandOverride: args.commandOverride,
    agentArgs: args.agentArgs,
    embedCwd,
    clearEnvNames
  })
}

export function resolveAiVaultResumeHost(args: AiVaultResumeWorktreeArgs): AiVaultResumeHostShell {
  return resolveAiVaultResumeHostShell({
    session: args.session,
    workspacePlatform: getAiVaultResumePlatform(args.state, args.worktreeId),
    localLiveShell: (platform) =>
      resolveAiVaultResumeStartupShell({
        state: args.state,
        worktreeId: args.worktreeId,
        platform
      })
  })
}
