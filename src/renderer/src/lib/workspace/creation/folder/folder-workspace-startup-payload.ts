import { toAgentLaunchPreferences } from '#shared/agent-launch/choices/agent-launch-preferences'
import type { FolderWorkspaceCreateInput } from '#shared/folder-workspaces/folder-workspace-create'
import type { SubmitFolderWorkspaceCreateParams } from './folder-workspace-composer-submit-input'
import type { buildAgentStartupPlan } from '#shared/agent-launch/startup/tui-agent-startup'
import { tuiAgentToAgentKind } from '#shared/agent-status/identity/agent-kind'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import type { WorktreeStartupPayload } from '@/lib/workspace/creation/worktree-startup-payload'

type FolderStartupPayloadInput = Pick<
  SubmitFolderWorkspaceCreateParams,
  'quickAgent' | 'launchInputs' | 'sessionOptions' | 'note'
> & {
  startupPlan: ReturnType<typeof buildAgentStartupPlan> | null
  requestedAgentArgs: SubmitFolderWorkspaceCreateParams['agentArgs']
  launchDraftPrompt: string | null
  launchSource: NonNullable<SubmitFolderWorkspaceCreateParams['launchSource']>
}

export function buildFolderWorkspaceStartupPayload({
  quickAgent,
  startupPlan,
  launchInputs,
  requestedAgentArgs,
  sessionOptions,
  launchDraftPrompt,
  note,
  launchSource
}: FolderStartupPayloadInput): WorktreeStartupPayload | undefined {
  return quickAgent && isTuiAgent(quickAgent) && startupPlan
    ? {
        command: startupPlan.launchCommand,
        ...(startupPlan.env ? { env: startupPlan.env } : {}),
        launchConfig: startupPlan.launchConfig,
        ...(startupPlan.launchToken ? { launchToken: startupPlan.launchToken } : {}),
        launchAgent: quickAgent,
        freshAgentLaunch: {
          agentArgs: launchInputs ? launchInputs.agentArgs : requestedAgentArgs,
          sessionOptions,
          prompt: launchDraftPrompt ?? note,
          promptDelivery: launchDraftPrompt ? ('draft' as const) : ('auto-submit' as const),
          legacy: () => ({
            startupPlan,
            pasteDraftAfterLaunch: startupPlan.draftPrompt ?? startupPlan.followupPrompt ?? null,
            submitPastedPrompt: Boolean(startupPlan.followupPrompt)
          })
        },
        // For OpenCode these replace the planned command, which carries the note.
        ...(startupPlan.sessionOptions && quickAgent !== 'opencode'
          ? { sessionOptions: startupPlan.sessionOptions }
          : {}),
        ...(startupPlan.draftPrompt ? { draftPrompt: startupPlan.draftPrompt } : {}),
        ...(startupPlan.startupCommandDelivery
          ? { startupCommandDelivery: startupPlan.startupCommandDelivery }
          : {}),
        // Command Code lacks prompt-submit hooks; seed working status as worktree and tab launches do.
        ...(quickAgent === 'command-code' && !launchDraftPrompt && note.trim().length > 0
          ? { initialAgentStatus: { agent: quickAgent, prompt: note.trim() } }
          : {}),
        telemetry: {
          agent_kind: tuiAgentToAgentKind(quickAgent),
          launch_source: launchSource,
          request_kind: 'new' as const
        }
      }
    : undefined
}

export function buildFolderWorkspaceHostStartupPayload({
  quickAgent,
  agentArgs,
  sessionOptions,
  launchSource,
  note,
  launchDraftPrompt
}: Pick<
  SubmitFolderWorkspaceCreateParams,
  'quickAgent' | 'agentArgs' | 'sessionOptions' | 'note'
> & {
  launchSource: NonNullable<SubmitFolderWorkspaceCreateParams['launchSource']>
  launchDraftPrompt: string | null
}): Partial<FolderWorkspaceCreateInput> {
  return {
    ...(launchDraftPrompt ? { startupDraft: launchDraftPrompt } : { startupPrompt: note }),
    startupAgent: quickAgent && isTuiAgent(quickAgent) ? quickAgent : undefined,
    startupAgentArgs: agentArgs,
    startupSessionOptions: sessionOptions,
    startupLaunchPreferences:
      quickAgent && isTuiAgent(quickAgent)
        ? toAgentLaunchPreferences(sessionOptions, quickAgent)
        : undefined,
    launchSource
  }
}
