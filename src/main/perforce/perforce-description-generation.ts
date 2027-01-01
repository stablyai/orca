import type { CommitMessageDraftContext } from '../../shared/source-control/ai/generation/commit-message-generation'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import { resolvePerforceAiParams } from '../../shared/perforce/perforce-ai-params'
import { requireRelativePaths } from '../../shared/perforce/perforce-arguments'
import type { PerforceBackend } from '../../shared/perforce/perforce-backend'
import { buildPerforceDescriptionPrompt } from '../../shared/perforce/perforce-description-prompt'
import type { PerforceSettings } from '../../shared/perforce/perforce-settings'
import {
  prepareLocalCommitMessageAgentEnv,
  type CommitMessageAgentEnvironmentResolvers
} from '../text-generation/execution/commit-message-agent-environment'
import { generateCommitMessageFromContext } from '../text-generation/commit-message-text-generation'
import type { GenerateCommitMessageResult } from '../text-generation/source-control-text-generation-types'
import { sshHostNotServedMessage } from '../providers/ssh-host-not-served-error'

export type PerforceDescriptionChangelist = 'default' | 'new' | number

/** Where the description agent runs: on the workspace's SSH host, or on this machine (WSL included). */
export type PerforceDescriptionAgentHost =
  | { kind: 'ssh'; connectionId: string }
  | {
      kind: 'local'
      wslDistro?: string
      agentEnvironment: CommitMessageAgentEnvironmentResolvers | undefined
    }

async function buildContext(
  backend: PerforceBackend,
  cwd: string,
  changelist: PerforceDescriptionChangelist,
  rawFilePaths: unknown
): Promise<CommitMessageDraftContext> {
  const filePaths = requireRelativePaths(rawFilePaths)
  const patch = await backend.diffText(cwd, filePaths)
  const label =
    changelist === 'default'
      ? 'default changelist'
      : changelist === 'new'
        ? 'new changelist'
        : `changelist ${changelist}`
  // Why: the shared prompt is worded for git; the file summary tells the agent this is a Perforce changelist.
  return {
    branch: null,
    stagedSummary: `Perforce ${label} (opened files):\n${filePaths.join('\n')}`,
    stagedPatch: patch
  }
}

/**
 * Drafts a changelist description with Settings > Perforce's agent and instructions, from the diff of
 * the given opened files. Desktop IPC and the runtime both call this; p4 runs in the caller's
 * settings scope.
 */
export async function generatePerforceDescription(input: {
  settings: Pick<GlobalSettings, 'defaultTuiAgent' | 'agentCmdOverrides'> &
    Partial<Pick<GlobalSettings, 'disabledTuiAgents'>>
  perforce: PerforceSettings
  backend: PerforceBackend
  cwd: string
  changelist: PerforceDescriptionChangelist
  filePaths: unknown
  agentHost: PerforceDescriptionAgentHost
}): Promise<GenerateCommitMessageResult> {
  const { perforce, cwd, agentHost } = input
  if (!perforce.aiDescriptionEnabled) {
    return { success: false, error: 'AI descriptions are turned off in Settings > Perforce.' }
  }
  const resolved = resolvePerforceAiParams({ settings: input.settings, perforce })
  if (!resolved.ok) {
    return { success: false, error: resolved.error }
  }
  // Why: an SSH host's Orca server writes its own descriptions; one no server serves refuses as Git does.
  if (agentHost.kind === 'ssh') {
    return { success: false, error: sshHostNotServedMessage(agentHost.connectionId) }
  }
  const context = await buildContext(input.backend, cwd, input.changelist, input.filePaths).catch(
    () => null
  )
  if (!context) {
    return { success: false, error: 'Failed to read the changelist diff.' }
  }
  const prompt = buildPerforceDescriptionPrompt(context, perforce.aiInstructions)
  const { wslDistro } = agentHost
  const localEnv = await prepareLocalCommitMessageAgentEnv(
    resolved.params.agentId,
    agentHost.agentEnvironment,
    wslDistro ? { runtime: 'wsl', wslDistro } : { runtime: 'host' }
  )
  if (!localEnv.ok) {
    return { success: false, error: localEnv.error }
  }
  return generateCommitMessageFromContext(
    context,
    resolved.params,
    { kind: 'local', cwd, ...(wslDistro ? { wslDistro } : {}), env: localEnv.env },
    prompt
  )
}
