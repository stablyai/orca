import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId
} from '#shared/execution-host/execution-host'
import {
  buildVibeHistoryCopyCommand,
  canPrepareVibeHistoryCopy
} from '#shared/ai-vault/resume/vibe-history-copy-command'
import { resolveStartupShell } from '#shared/agent-launch/startup/tui-agent-startup-shell'
import { assertAntigravityReferenceTarget } from './ai-vault-antigravity-reference-target'
import type { AiVaultSessionDragPayload } from '@/lib/agent-session/resume/history/ai-vault-session-drag'
import { resolveAiVaultResumeStartupShell } from '@/lib/agent-session/resume/history/ai-vault-resume-shell'
import {
  getAiVaultResumePlatform,
  type AiVaultResumePlatformState
} from '@/lib/agent-session/resume/history/ai-vault-resume-platform'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import {
  buildAiVaultLocalResumeStartup,
  type AiVaultResumeCommandSession,
  type AiVaultResumeHostShell,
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

export type AiVaultResumeWorktreeArgs = {
  state: AiVaultResumePlatformState
  worktreeId?: string | null
  session: AiVaultResumeCommandSession
  commandOverride?: string | null
  agentArgs?: string
}

export async function buildAiVaultResumeCopyCommandForWorktree(
  args: AiVaultResumeWorktreeArgs
): Promise<string> {
  const { session } = args
  if (session.agent === 'mistral-vibe') {
    const result =
      canPrepareVibeHistoryCopy(session.filePath) &&
      (await window.api.aiVault.prepareSessionResume({
        agent: session.agent,
        filePath: session.filePath,
        sessionId: session.sessionId,
        codexHome: null,
        executionHostId: session.executionHostId ?? LOCAL_EXECUTION_HOST_ID,
        vibeCopyCwd: session.cwd
      }))
    if (!result || !result.vibeCopyAccount) {
      throw new Error('The session host could not identify the Vibe account for this command.')
    }
    const host = resolveAiVaultResumeHost(args)
    return buildVibeHistoryCopyCommand(
      session,
      result.vibeCopyAccount,
      resolveStartupShell(host.platform, host.liveShell),
      args.commandOverride
    )
  }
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
  movedTo?: AiVaultResumeCommandSession['movedTo']
  worktreeId: string
}): AiVaultResumeStartup | null {
  if (args.payload.sessionCwd === undefined || !args.payload.sessionFilePath) {
    return null
  }
  return buildAiVaultResumeStartupForWorktree({
    state: args.state,
    worktreeId: args.worktreeId,
    session: aiVaultSessionAfterResumePreparation(
      {
        agent: args.payload.agent,
        sessionId: args.payload.sessionId,
        cwd: args.payload.sessionCwd,
        movedTo: args.movedTo,
        codexHome: args.payload.codexHome ?? null,
        executionHostId: args.payload.sessionExecutionHostId,
        filePath: args.payload.sessionFilePath
      },
      args.prepared
    ),
    commandOverride: isTuiAgent(args.payload.agent)
      ? args.state.settings?.agentCmdOverrides?.[args.payload.agent]
      : undefined
  })
}

function buildAiVaultResumeForWorktree(
  args: AiVaultResumeWorktreeArgs,
  embedCwd: boolean,
  /** Copied lines strip env from the agent command; spawned startups use envToDelete. */
  clearEnvNames?: readonly string[]
): AiVaultResumeStartup {
  assertAntigravityReferenceTarget(args)
  // A session resumes only on its own host, where this client's launch settings never apply.
  const pairedHost = parseExecutionHostId(args.session.executionHostId)?.kind === 'runtime'
  const commandOverride = pairedHost ? undefined : args.commandOverride
  const remote = buildAiVaultRemoteResumeStartup(args.session, commandOverride)
  if (remote) {
    return remote
  }
  const host = resolveAiVaultResumeHost(args)
  return buildAiVaultLocalResumeStartup({
    session: args.session,
    host,
    settings: pairedHost ? { agentPermissionDefault: 'own' } : args.state.settings,
    commandOverride,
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
