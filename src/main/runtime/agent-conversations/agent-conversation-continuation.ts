import {
  AGENT_CONVERSATION_REFUSAL_CODES as CODES,
  type AgentContinuationResult
} from '#shared/agent-conversations/agent-conversation-contracts'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { buildAgentSessionContinuationPrompt } from '#shared/agent-session/conversation-context/agent-session-continuation'
import { isTerminalHandle } from '#shared/terminal/terminal-handle-prefix'
import { isTerminalLeafId, makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { agentHookServer } from '../../agent-hooks/server/agent-hook-server'
import {
  needsWslHostResolution,
  toHostReadableTranscriptPath
} from '../../native-chat/transcript-discovery/host-readable-transcript-path'
import type { RpcContext } from '../rpc/core'
import { resolveTabListTarget } from '../session-tabs/person/person-workspace-target'
import { connectionEvidenceHostId } from '../workspaces/process-listing/runtime-worktree-summary-paths'
import { resolveAgentConversation } from './agent-conversation-address'
import { agentConversationStatuses } from './agent-conversation-list'
import { locateTerminalAgentTranscript } from './agent-conversation-read'
import { AgentConversationRefusal } from './agent-conversation-refusal'

/** Desktop's Hand Off to Agent prompt for a terminal agent conversation. Starts and wakes nothing. */
export async function prepareAgentContinuation(
  ctx: RpcContext,
  source: string,
  worktree?: string
): Promise<AgentContinuationResult> {
  const trimmed = source.trim()
  const pane = isTerminalHandle(trimmed) ? await conversationOfTerminal(ctx, trimmed) : null
  const resolved = await resolveAgentConversation(ctx.runtime.parts.host, pane?.id ?? trimmed)
  if (resolved.kind === 'chat') {
    throw new AgentConversationRefusal(
      CODES.continuationChat,
      `Agent ${resolved.orcaSessionId} is a chat, which the CLI cannot hand off. Read it with \`orca agent read\` and start the next agent with \`orca agent launch --prompt\`.`
    )
  }
  const { orcaSessionId } = resolved
  const { source: transcript } = await locateTerminalAgentTranscript(ctx, orcaSessionId)
  // A recorded file this host cannot open now would hand the new agent nothing. A path inside WSL
  // is left unprobed: a distro that is not running reads as missing, and the launch starts it.
  const recorded = transcript.providerSession.transcriptPath
  if (
    recorded &&
    !needsWslHostResolution(recorded) &&
    !(await toHostReadableTranscriptPath(recorded))
  ) {
    throw new AgentConversationRefusal(
      CODES.noTranscript,
      `Orca cannot open agent ${orcaSessionId}'s recorded transcript, so there is nothing to hand off. Start the next agent with \`orca agent launch --prompt\`.`
    )
  }
  // The prompt names the transcript by path, which a workspace on an SSH host cannot open; WSL
  // distros and the Windows side count as this machine. Read form: launch mode materializes.
  if (worktree !== undefined) {
    const target = await ctx.runtime.parts.catalog.resolveTerminalWorkspaceLaunchScope(
      worktree,
      undefined,
      {
        readOnly: true
      }
    )
    const sourceHost = connectionEvidenceHostId(transcript.connectionId)
    const targetHost = connectionEvidenceHostId(target.connectionId)
    if (sourceHost !== targetHost) {
      throw new AgentConversationRefusal(
        CODES.continuationCrossHost,
        `The transcript of agent ${orcaSessionId} is on this machine, and workspace ${target.id} runs on ${targetHost}, where the new agent cannot read it. Pass a --worktree on this machine, or read the transcript with \`orca agent read\` and start the agent there with \`orca agent launch --prompt\`.`
      )
    }
  }
  const statuses = await agentConversationStatuses(resolved)
  // A handle names its own pane and workspace; an ID takes the first place, else the record that named the transcript.
  const status = pane ? statuses.find((row) => row.paneKey === pane.paneKey) : statuses[0]
  const worktreeId = pane?.worktreeId ?? status?.worktreeId ?? transcript.worktreeId
  // A slept pane has no terminal to ask for a working directory, and asking would mint it a handle.
  const handle =
    pane?.handle ??
    (status && ctx.runtime.parts.records.hasLiveTerminalForPaneKey(status.paneKey)
      ? ctx.runtime.parts.records.getTerminalHandleForPaneKey(status.paneKey)
      : null)
  const agent = transcript.key.agent
  const transcriptPath = transcript.providerSession.transcriptPath
  const prompt = buildAgentSessionContinuationPrompt(
    {
      sourceAgent: isTuiAgent(agent) ? agent : null,
      capturedText: '',
      sourceLabel: pane?.paneKey ?? status?.paneKey,
      sourceWorkingDirectory: handle
        ? await ctx.runtime.parts.queries.resolveTerminalCwd(handle)
        : undefined,
      transcriptPath,
      lastPrompt: status?.prompt,
      lastAssistantMessage: status?.lastAssistantMessage
    },
    'focused'
  )
  // A database-backed agent's row names a store, not a file the next agent can read.
  if (!prompt || !transcriptPath) {
    throw new AgentConversationRefusal(
      CODES.noTranscript,
      `Orca has no transcript file for agent ${orcaSessionId} to hand off. Read it with \`orca agent read\` and start the next agent with \`orca agent launch --prompt\`.`
    )
  }
  return {
    orcaSessionId,
    agent,
    transcriptPath,
    ...(worktreeId ? { worktreeId } : {}),
    prompt
  }
}

/** The conversation a terminal's pane runs now, as `terminal.agentId` finds it; `/clear` gives the next one a new id. */
async function conversationOfTerminal(
  ctx: RpcContext,
  handle: string
): Promise<{ id: string; paneKey: string; worktreeId: string; handle: string }> {
  const { runtime, callerScope } = ctx
  const shown = await runtime.parts.queries.showTerminal(handle)
  const paneKey = isTerminalLeafId(shown.leafId) ? makePaneKey(shown.tabId, shown.leafId) : null
  const { list } = resolveTabListTarget(
    runtime.parts.bots.records.list(),
    shown.worktreeId,
    callerScope
  )
  const id =
    paneKey &&
    (await agentHookServer.resolvePaneAgentId(
      paneKey,
      () =>
        runtime.parts.sessions.getWorkspaceSessionForWorktree(list)
          ?.sleepingAgentSessionsByPaneKey?.[paneKey]
    ))
  if (!id || !paneKey) {
    throw new AgentConversationRefusal(
      CODES.noTranscript,
      `Terminal ${handle} runs no agent conversation Orca can name. Pass the agent's orca_session_id: from \`orca agent list\`.`
    )
  }
  return { id, paneKey, worktreeId: shown.worktreeId, handle }
}
