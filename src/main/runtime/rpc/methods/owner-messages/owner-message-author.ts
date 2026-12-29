import type { OwnerMessage } from '#shared/owner-messages/owner-message'
import type { TerminalAgent } from '#shared/agent-status/identity/terminal-agent'
import {
  LOCAL_EXECUTION_HOST_ID,
  toSshExecutionHostId
} from '#shared/execution-host/execution-host'
import { launchTokenHash } from '#shared/agent-hook-listener/transport/agent-hook-spool'
import type {
  AskerProcess,
  OwnerMessageAsker
} from '../../../orchestration/db/owner-messages/owner-message-rows'
import { sessionCallerOf } from '../../../orchestration/addressing/orchestration-caller-identity'
import {
  lineageLiveSession,
  readAgentSessionRecordStore
} from '../../../orchestration/addressing/session-lineage/structured-session-lineage'
import { selectLatestAgentStatusRow } from '../../../workspaces/process-listing/runtime-hook-agent-row-selection'
import { InvalidArgumentError, type RpcContext } from '../../core'
import { askerProcessOf, handTypedAgentOf, paneAgentOfCaller } from './hand-typed-agent-caller'

const AGENTS_ONLY =
  'Only an agent running in an Orca terminal pane or chat on this computer can write to its owner: one Orca launched, or one typed into an Orca terminal on macOS or Linux, calling orca itself. Run this from inside that agent, not from a plain shell.'

type AuthorContext = Pick<
  RpcContext,
  'runtime' | 'caller' | 'orchestrationCaller' | 'orchestrationCompatibilityEvidence'
>

export type VerifiedAuthor = {
  author: OwnerMessageAsker
  handTypedAgent: TerminalAgent | null
}

type LaunchedAgent = Omit<OwnerMessageAsker, 'process'>

function launchedAgentOf({
  runtime,
  orchestrationCompatibilityEvidence
}: AuthorContext): LaunchedAgent | null {
  const terminal = runtime.parts.orchestration.verifyOrchestrationCompatibilityCaller(
    orchestrationCompatibilityEvidence,
    { currentRuntimeLaunchSufficient: true }
  )
  if (!terminal?.paneKey) {
    return null
  }
  return {
    worktreeId: runtime.parts.records.getTerminalWorktreeIdForPaneKey(terminal.paneKey),
    paneKey: terminal.paneKey,
    orcaSessionId: null,
    processIncarnation: terminal.processIncarnation,
    launchTokenHash: terminal.launchTokenHash,
    askerHost:
      terminal.hostScope.kind === 'ssh'
        ? toSshExecutionHostId(terminal.hostScope.targetId)
        : LOCAL_EXECUTION_HOST_ID
  }
}

function heldLaunchAgentOf({
  runtime,
  orchestrationCompatibilityEvidence: evidence
}: AuthorContext): LaunchedAgent | null {
  const tokenHash = launchTokenHash(evidence?.launchToken)
  const terminalHandle = evidence?.terminalHandle?.trim() ?? ''
  const paneKey = evidence?.paneKey?.trim() ?? ''
  if (!tokenHash || !terminalHandle || !paneKey || evidence?.host !== undefined) {
    return null
  }
  const { orchestration, records } = runtime.parts
  const terminal = orchestration.getOrchestrationDispatchAuthority(terminalHandle)
  if (
    !terminal?.processIncarnation ||
    terminal.paneKey !== paneKey ||
    terminal.hostScope.kind !== 'local'
  ) {
    return null
  }
  const confirmed = orchestration.orchestrationCallerVerifier.confirmAgent(
    paneKey,
    { processIncarnation: terminal.processIncarnation, launchTokenHash: tokenHash },
    (key) => records.getTerminalHandleForPaneKey(key)
  )
  return confirmed === terminalHandle
    ? {
        worktreeId: records.getTerminalWorktreeIdForPaneKey(paneKey),
        paneKey,
        orcaSessionId: null,
        processIncarnation: terminal.processIncarnation,
        launchTokenHash: tokenHash,
        askerHost: LOCAL_EXECUTION_HOST_ID
      }
    : null
}

/** So a later program in the same shell, which inherits the launch token, is not the agent that asked. */
async function launchedAgentProcess(
  context: AuthorContext,
  callerPid: number | undefined,
  launched: LaunchedAgent
): Promise<AskerProcess | null> {
  if (launched.askerHost !== LOCAL_EXECUTION_HOST_ID) {
    return null
  }
  const own = await paneAgentOfCaller(context, callerPid)
  return own && own.processIncarnation === launched.processIncarnation
    ? askerProcessOf(own.agent)
    : null
}

export async function verifiedAgentOf(
  context: AuthorContext,
  callerPid: number | undefined
): Promise<VerifiedAuthor | null> {
  const session = sessionCallerOf(context.orchestrationCaller)
  if (session) {
    return {
      author: {
        worktreeId: session.workspaceId,
        paneKey: session.paneKey,
        orcaSessionId: session.orcaSessionId,
        processIncarnation: null,
        launchTokenHash: null,
        process: null,
        askerHost: null
      },
      handTypedAgent: null
    }
  }
  const launched = launchedAgentOf(context) ?? heldLaunchAgentOf(context)
  if (launched) {
    return {
      author: { ...launched, process: await launchedAgentProcess(context, callerPid, launched) },
      handTypedAgent: null
    }
  }
  const handTyped = await handTypedAgentOf(context, callerPid)
  const process = handTyped ? await askerProcessOf(handTyped.agent) : null
  if (!handTyped || !process) {
    return null
  }
  return {
    author: {
      worktreeId: context.runtime.parts.records.getTerminalWorktreeIdForPaneKey(handTyped.paneKey),
      paneKey: handTyped.paneKey,
      orcaSessionId: null,
      processIncarnation: handTyped.processIncarnation,
      launchTokenHash: null,
      process,
      askerHost: LOCAL_EXECUTION_HOST_ID
    },
    handTypedAgent: handTyped.agent.agent
  }
}

export async function authorOf(
  context: AuthorContext,
  callerPid: number | undefined
): Promise<VerifiedAuthor> {
  const verified = await verifiedAgentOf(context, callerPid)
  if (!verified) {
    throw new InvalidArgumentError(AGENTS_ONLY)
  }
  return verified
}

type Writer = Pick<OwnerMessage, 'agent' | 'model'>

export function writerOf(
  runtime: RpcContext['runtime'],
  { author, handTypedAgent }: VerifiedAuthor
): Writer {
  if (author.orcaSessionId) {
    const store = readAgentSessionRecordStore()
    const record = store
      ? (lineageLiveSession(store, author.orcaSessionId) ?? store.getRecord(author.orcaSessionId))
      : null
    return { agent: record?.provider ?? null, model: record?.options?.model ?? null }
  }
  const { paneKey } = author
  const handle = paneKey ? runtime.parts.records.getTerminalHandleForPaneKey(paneKey) : null
  const row = paneKey
    ? selectLatestAgentStatusRow({
        handles: new Set(handle ? [handle] : []),
        paneKey,
        hookRows: runtime.parts.agents.getAgentStatusRowsForPane(paneKey)
      })
    : null
  const agent = handTypedAgent ?? row?.agentType ?? null
  return { agent, model: row && row.agentType === agent ? (row.model ?? null) : null }
}
