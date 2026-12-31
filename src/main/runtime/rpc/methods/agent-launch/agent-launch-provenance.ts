import {
  isOrcaSessionId,
  type OrcaSessionId
} from '#shared/agent-session/identity/orca-session-address'
import type { RpcCallerIdentity } from '../../callers/rpc-caller-identity'

type AgentLaunchProvenance = {
  launchedByAgent?: true
  parentSessionId?: string
  ephemeral?: true
}

type ProvenanceRuntime = {
  parts: {
    records: {
      getPaneKeyForTerminalHandle: (handle: string) => string | null
      getLivePtyForHandle: (handle: string) => { record: { ptyId: string | null } } | null
      handles: ReadonlyMap<string, { ptyId: string | null }>
      ptysById: ReadonlyMap<string, { launchAgent?: string | null }>
    }
    agents: {
      checkTerminalAgentPresence: (handle: string, maxAgeMs: number) => Promise<string | null>
      getFreshExplicitAgentStatusForPty: (handle: string, ptyId: string) => unknown
      readAgentStatusOfPanes: (
        panes: readonly string[]
      ) => readonly { orcaSessionId?: string | null }[]
    }
  }
}

type ProvenanceContext = {
  caller?: RpcCallerIdentity
  orchestrationCompatibilityEvidence?: {
    agentSessionId?: string
    terminalHandle?: string
    paneKey?: string
  }
  runtime: ProvenanceRuntime
}

async function detectTerminalAgentCaller(
  runtime: ProvenanceRuntime,
  handle: string,
  paneKeyHint?: string
): Promise<{ isAgent: boolean; sessionId?: OrcaSessionId }> {
  const { records, agents } = runtime.parts
  const ptyId = (records.getLivePtyForHandle(handle)?.record ?? records.handles.get(handle))?.ptyId
  let isAgent = false
  if (ptyId) {
    const presence = await agents.checkTerminalAgentPresence(handle, 0)
    isAgent =
      presence === 'live' || presence === 'exited'
        ? presence === 'live'
        : Boolean(records.ptysById.get(ptyId)?.launchAgent) ||
          agents.getFreshExplicitAgentStatusForPty(handle, ptyId) !== null
  }
  if (!isAgent) {
    return { isAgent: false }
  }
  const paneKey = records.getPaneKeyForTerminalHandle(handle) ?? paneKeyHint ?? null
  const status = paneKey ? agents.readAgentStatusOfPanes([paneKey])[0] : undefined
  const sessionId =
    status?.orcaSessionId && isOrcaSessionId(status.orcaSessionId)
      ? status.orcaSessionId
      : undefined
  return { isAgent: true, ...(sessionId ? { sessionId } : {}) }
}

/** Captures explicit launch provenance and same-host calling-agent identity without flagging ordinary user launches. */
export async function resolveAgentLaunchProvenance(
  context: ProvenanceContext,
  input: { ephemeral?: true; parentSessionId?: string }
): Promise<AgentLaunchProvenance> {
  let launchedByAgent: true | undefined = input.parentSessionId ? true : undefined
  let parentSessionId =
    input.parentSessionId && isOrcaSessionId(input.parentSessionId)
      ? input.parentSessionId
      : undefined

  // Only local CLI calls can name a same-host agent session; windows, phones, and remote CLIs cannot.
  if (context.caller?.kind === 'local-cli') {
    const evidence = context.orchestrationCompatibilityEvidence
    if (evidence?.agentSessionId && isOrcaSessionId(evidence.agentSessionId)) {
      launchedByAgent = true
      parentSessionId ??= evidence.agentSessionId
    } else if (evidence?.terminalHandle) {
      const terminal = await detectTerminalAgentCaller(
        context.runtime,
        evidence.terminalHandle,
        evidence.paneKey
      )
      if (terminal.isAgent) {
        launchedByAgent = true
        parentSessionId ??= terminal.sessionId
      }
    }
  }

  return {
    ...(launchedByAgent ? { launchedByAgent } : {}),
    ...(parentSessionId ? { parentSessionId } : {}),
    ...(input.ephemeral ? { ephemeral: true as const } : {})
  }
}
