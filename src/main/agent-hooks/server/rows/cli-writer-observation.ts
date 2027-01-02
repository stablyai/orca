import type { AgentHookEventPayload } from '#shared/agent-hook-listener/listener-event'
import {
  readTmuxHookPane,
  readTmuxHookPaneHint
} from '#shared/agent-hook-listener/presence/tmux-client-attachment'
import type { AgentHookSource } from '#shared/agent-hook-listener/transport/agent-hook-relay'
import { agentProviderSessionsEqual } from '#shared/agent-session/lifecycle/resume/agent-provider-session-equality'
import { sameAgentStatusTerminalOwner } from '#shared/agent-status/identity/agent-status-terminal-owner'
import {
  type AgentProcessIdentity,
  type AgentProcessVerdict,
  isSameAgentProcess
} from '#shared/agent-status/process/agent-process-presence'
import type { AgentStatusObservedPaneIdentities } from '../../../runtime/terminal/identity/agent-status-observed-pane-identity'
import {
  type AgentStatusRuntimeEnrichment,
  resolveAgentStatusBinding
} from '../../observations/agent-status-ipc-boundary'
import { type CliWriterTopology, cliWriterTopology } from './cli-writer-topology'

export type CliWriterObservation = {
  current: () => boolean
  presence: () => Promise<AgentProcessVerdict | null>
  topology: CliWriterTopology
}

export function retainOpenCodeWriterTopology(
  event: AgentHookEventPayload | null,
  source: AgentHookSource,
  body: unknown
): void {
  if (
    !event?.providerSession ||
    (source !== 'opencode' && source !== 'opencode2' && source !== 'mimo-code') ||
    !body ||
    typeof body !== 'object'
  ) {
    return
  }
  const major = 'opencodeMajor' in body ? body.opencodeMajor : undefined
  const topology =
    typeof major === 'number' && major >= 2
      ? 'pane-owned'
      : ('opencodeSharedServer' in body && body.opencodeSharedServer === 1) ||
          ('opencodeTui' in body && body.opencodeTui === 1)
        ? 'shared'
        : 'unverifiable'
  event.executionHost = topology
}

/** A tmux server outlives the pane it was started from, so nothing it publishes is pane-owned. */
export function tmuxCliWriterEvent<T extends AgentHookEventPayload>(row: T): T {
  return row.providerSession ? { ...row, executionHost: 'shared' } : row
}

/** A hook that ran inside a tmux pane reaches this pane through a client; its server outlives the
 *  pane even after the client detaches, when the pane's foreground no longer shows tmux. A pane
 *  that only inherited Orca's own tmux environment hosts nothing. */
export function retainTmuxHookWriterTopology(
  event: AgentHookEventPayload | null,
  body: unknown,
  env: NodeJS.ProcessEnv = process.env
): void {
  if (!event?.providerSession || !body || typeof body !== 'object') {
    return
  }
  const tmux =
    readTmuxHookPane('tmux' in body ? body.tmux : undefined) ??
    readTmuxHookPaneHint('tmuxPane' in body ? body.tmuxPane : undefined)
  const inherited = readTmuxHookPaneHint(
    env.TMUX_PANE && env.TMUX ? `${env.TMUX_PANE} ${env.TMUX.split(',')[0]}` : undefined
  )
  // A decided binding keeps its topology.
  if (tmux && !(inherited?.pane === tmux.pane && inherited.socket === tmux.socket)) {
    event.executionHost ??= 'shared'
  }
}

export type CliWriterExecutionMatches = (
  row: AgentHookEventPayload,
  baseline?: AgentHookEventPayload
) => boolean

export function cliWriterExecutionMatcher(
  identities: Pick<AgentStatusObservedPaneIdentities, 'read'>,
  runtime: AgentStatusRuntimeEnrichment
): CliWriterExecutionMatches {
  return (row, baseline) => {
    const current = resolveAgentStatusBinding(row.paneKey, runtime)
    if (
      current.kind === 'unresolved' ||
      (row.terminalHandle && row.terminalHandle !== current.terminalHandle)
    ) {
      return false
    }
    if (!baseline) {
      return true
    }
    const observed = identities.read(baseline.paneKey)
    return (
      observed.kind === 'observed' &&
      observed.terminalHandle === current.terminalHandle &&
      observed.processIncarnation === current.processIncarnation
    )
  }
}

/** Whether the baseline's conversation goes on in a shared host that reported it itself. */
function continuesSharedConversation(
  row: AgentHookEventPayload,
  baseline: AgentHookEventPayload
): boolean {
  return (
    cliWriterTopology(baseline) === 'shared' &&
    // Only a client was attached there; the conversation's own agent reporting is the pane's.
    !baseline.attachedFrom &&
    row.payload.agentType === baseline.payload.agentType &&
    sameAgentStatusTerminalOwner(baseline, row) &&
    agentProviderSessionsEqual(row.payload.agentType, baseline.providerSession, row.providerSession)
  )
}

/** Validate before enriched listeners can recapture a replacement execution as this row's owner. */
export function deriveCliWriterTopology<T extends AgentHookEventPayload>(
  row: T,
  baseline: AgentHookEventPayload | undefined,
  matches: CliWriterExecutionMatches | null,
  newRun = false,
  sender: AgentProcessIdentity | undefined = row.agentPresence?.process
): T {
  const binding = row.providerSession
  if (!binding) {
    return row
  }
  const owner = baseline?.agentPresence?.process
  const mayBeOwner = () => !sender || !owner || isSameAgentProcess(sender, owner)
  const inherited = baseline?.providerSession === binding

  if (row.executionHost === undefined) {
    if (!inherited || baseline.executionHost === undefined) {
      const continued =
        baseline &&
        !newRun &&
        continuesSharedConversation(row, baseline) &&
        mayBeOwner() &&
        matches?.(row, baseline)
      return continued ? tmuxCliWriterEvent(row) : row
    }
    // The host follows the conversation's binding.
    row = {
      ...row,
      executionHost: baseline.executionHost,
      ...(baseline.attachedFrom ? { attachedFrom: baseline.attachedFrom } : {})
    }
  }

  const verified =
    !newRun &&
    row.connectionId === null &&
    mayBeOwner() &&
    (!inherited ||
      (baseline.connectionId === null &&
        baseline.worktreeId === row.worktreeId &&
        baseline.payload.agentType === row.payload.agentType)) &&
    matches?.(row, inherited ? baseline : undefined)
  // A tmux host outlives an unverified writer too; only an unverified pane-owned claim is dropped.
  if (verified || row.executionHost === 'shared') {
    return row
  }
  const unverified = { ...row, providerSession: { ...binding } }
  delete unverified.executionHost
  return unverified
}
