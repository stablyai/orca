import { acpBeforeResumeReplacementReason } from '../launch/acp-conversation-backend-contract'
import { assertAcpFullAccessAllowed } from '../launch/acp-launch-invocation'
import type { AcpLaunchSpec } from '../launch/acp-launch-contract'
import { takeAcpKeptVersionSkip } from '../launch/acp-launch-version'
import { acpKeptToolsDiffer, acpLaunchNote } from './acp-kept-launch-permission'
import {
  launchRelayedProviderProcess,
  type ProviderRelayLaunch,
  type ProviderRelayWorkMarkers,
  type RelayedProviderProcess
} from '../../provider-relay/app-provider-relays'
import { readProcessStartTimeMs } from '../../runtime/agent-session/ownership/agent-session-process-identity-probe'
import { acpRelayFloors, type AcpRelayTurns } from './acp-relay-turns'
import { acpRelayWorkMarkers, acpSpecRelays } from './acp-relay-work-markers'
import { isJsonRpcAnswerAbove } from '../../provider-relay/relayed-json-rpc-lines'
import type { ProviderProcessLaunch } from '../../provider-process/provider-process-launch'
import { AgentSessionPreSpawnError } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import type { AcpStructuredSessionAdapterDeps } from '../session/acp-structured-session-adapter-deps'
import type { StructuredAgentSessionAcquireInput } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { AcpStructuredLaunch } from '../launch/acp-structured-launch-resolution'
import { acpKeptAgent, acpRelayKeep, restorableAcpSession } from './acp-kept-agent-state'
import { splitAccountNote, withAccountNote } from '../session/start/acp-restart-account'

export { acpKeptAgent, restorableAcpSession } from './acp-kept-agent-state'

/** A pid's start time; a kept agent that ended while Orca was closed still hands on its output,
 *  under a start time no live process has, so recovery never mistakes another one for it. */
export const keptAcpStartTime =
  (relayed: AcpRelayedProcess | null, read = readProcessStartTimeMs) =>
  async (pid: number): Promise<number | null> =>
    relayed && (relayed.child.exited ?? relayed.child.attachResult?.exit) ? 0 : await read(pid)

/** A relayed ACP agent with the prompt turns its ack floor reads. */
export type AcpRelayedProcess = RelayedProviderProcess & {
  turns: AcpRelayTurns
  /** Reattached for a launch whose app-bound tools it lacks: the next send goes to a fresh agent. */
  freshOwed?: true
  /** The login a reattached agent launched on, as its launch note says (`?` when unsaid). */
  keptAccountKey?: string
  /** Persisted bridge directory for reattaching a host-side background task stop bridge. */
  keptBridgeDir?: string
}

const BRIDGE_DIR_NOTE = ' bridge='

function withBridgeDirNote(note: string, bridgeDir: string | undefined): string {
  return bridgeDir ? `${note}${BRIDGE_DIR_NOTE}${JSON.stringify(bridgeDir)}` : note
}

export function splitBridgeDirNote(note: string | undefined): {
  note: string | undefined
  bridgeDir: string | undefined
} {
  if (note === undefined) {
    return { note, bridgeDir: undefined }
  }
  let searchEnd = note.length
  while (searchEnd >= 0) {
    const at = note.lastIndexOf(BRIDGE_DIR_NOTE, searchEnd)
    if (at === -1) {
      break
    }
    const candidate = note.slice(at + BRIDGE_DIR_NOTE.length)
    if (candidate.startsWith('"') && candidate.endsWith('"')) {
      try {
        const parsed: unknown = JSON.parse(candidate)
        if (typeof parsed === 'string') {
          return {
            note: note.slice(0, at),
            bridgeDir: parsed.length > 0 ? parsed : undefined
          }
        }
      } catch {
        // Separator occurred inside the JSON-encoded path; continue scanning left.
      }
    }
    if (at === 0) {
      break
    }
    searchEnd = at - 1
  }
  return { note, bridgeDir: undefined }
}

export function acpLaunchAppBound(
  launch: Pick<AcpStructuredLaunch, 'appBoundGrants' | 'toolFree'>
): boolean {
  return launch.appBoundGrants === true || launch.toolFree !== undefined
}

export function acpKeptLaunchStale(
  launch: Pick<
    AcpStructuredLaunch,
    | 'appBoundGrants'
    | 'toolFree'
    | 'toolsKey'
    | 'resume'
    | 'spec'
    | 'antigravityChatAuth'
    | 'mcpServers'
    | 'orcaMcpServerNames'
    | 'botScopedMcp'
    | 'hostMcpConfigAbsent'
  >,
  reattached: boolean,
  note: string | undefined
): boolean {
  return (
    acpLaunchAppBound(launch) ||
    (reattached &&
      (acpKeptToolsDiffer(note, launch.toolsKey) ||
        Boolean(
          acpBeforeResumeReplacementReason(launch.spec.conversationBackend, launch, launch.resume)
        )))
  )
}

export function acpRelayLaunchIdentity(
  spec: Pick<AcpLaunchSpec, 'agent' | 'fullAccessEnv'>,
  launch: Pick<AcpStructuredLaunch, 'fullAccess' | 'toolsKey'> &
    Partial<Pick<AcpStructuredLaunch, 'backgroundTaskStop'>>,
  launchAccountKey?: string
): { markers: ProviderRelayWorkMarkers; note: string } {
  const envGrant = launch.fullAccess && spec.fullAccessEnv !== undefined
  return {
    markers: acpRelayWorkMarkers(spec.agent, envGrant),
    note: withBridgeDirNote(
      withAccountNote(
        acpLaunchNote(launch.fullAccess, launch.toolsKey, envGrant),
        launchAccountKey
      ),
      launch.backgroundTaskStop?.bridgeDir
    )
  }
}

/**
 * Starts a chat's agent under the terminal daemon, or reattaches the one it kept running, so it
 * outlives a restart. Null: relaying isn't available here, and the caller launches as today. A
 * kept agent whose session can't be restored from what was kept is ended rather than reloaded (a
 * reload replays history and may replace the live session), and the chat cold-starts.
 */
export async function launchRelayedAcpAgent(
  input: {
    deps: Pick<AcpStructuredSessionAdapterDeps, 'spec' | 'logger'>
    acquire: Pick<StructuredAgentSessionAcquireInput, 'identity'>
    abandoned: () => boolean
    assertRestart?: () => void
    launchAccountKey?: string
  },
  /** `resume`: the session the chat reopens; a kept agent running another one can't carry on. */
  launch: Pick<
    AcpStructuredLaunch,
    | 'resume'
    | 'release'
    | 'appBoundGrants'
    | 'fullAccess'
    | 'toolFree'
    | 'toolsKey'
    | 'spec'
    | 'antigravityChatAuth'
    | 'mcpServers'
    | 'orcaMcpServerNames'
    | 'botScopedMcp'
    | 'hostMcpConfigAbsent'
    | 'kept'
    | 'backgroundTaskStop'
  >,
  processLaunch: ProviderProcessLaunch
): Promise<AcpRelayedProcess | null> {
  const { spec } = input.deps
  const versionSkipped = takeAcpKeptVersionSkip(input.acquire.identity.sessionId)
  if (!acpSpecRelays(spec)) {
    return null
  }
  // Grants no daemon start holds end with this app and a tool-free run's folder goes with its launch,
  // so neither starts a kept agent; the chat's kept one is still reattached, never a second beside
  // it, and owes a fresh agent at its next send.
  const appBound = acpLaunchAppBound(launch)
  const refuse = async (refused: unknown): Promise<never> => {
    // Nothing of this launch ran, so its files go.
    await launch.release?.().catch(() => undefined)
    throw new AgentSessionPreSpawnError(refused)
  }
  // Answers to this app's own requests pass a reattach's hold; everything else waits for the chat.
  let floor = Number.POSITIVE_INFINITY
  const { turns, continuation, ackFloor } = acpRelayFloors(
    Boolean(spec.dialect.childSessionStop),
    spec.dialect.messageRowId
  )
  const { markers, note } = acpRelayLaunchIdentity(spec, launch, input.launchAccountKey)
  const relay: ProviderRelayLaunch = {
    chatKey: input.acquire.identity.sessionId,
    markers: { ...markers, ackFloor, continuation },
    keep: { ...acpRelayKeep(spec.dialect), note },
    // The team's rule can arrive while the relay prepares.
    assertBeforeSpawn: () => assertAcpFullAccessAllowed(launch),
    passWhileHeld: (line) => isJsonRpcAnswerAbove(line, floor),
    // Without its program only the kept agent can run.
    ...(appBound || launch.kept === 'only' ? { only: 'reattach' as const } : {})
  }
  try {
    input.assertRestart?.()
    assertAcpFullAccessAllowed(launch)
  } catch (error) {
    return refuse(error)
  }
  const relayed = await launchRelayedProviderProcess(processLaunch, relay).catch(refuse)
  floor = relayed?.child.attachResult?.maxClientRequestId ?? 0
  const sessionId = launch.resume?.sessionId
  // The kept agent ended before the attach: this launch never checked its version or chose its
  // instructions by it, so it goes, and the chat's next message launches afresh.
  if (!relayed?.reattached && (versionSkipped || launch.kept === 'only')) {
    await relayed?.managed.close().catch(() => undefined)
    return refuse(new Error('agent_kept_running_gone'))
  }
  const kept = relayed?.reattached ? acpKeptAgent(relayed.child) : null
  if (relayed && kept && !restorableAcpSession(kept, sessionId)) {
    input.deps.logger?.warn('a kept ACP agent cannot carry on its chat', {
      scope: 'acp-kept-unrestorable',
      sessionId: input.acquire.identity.sessionId,
      agent: spec.agent,
      initialize: kept.initialize !== null,
      start: kept.sessionStart?.method ?? null,
      resume: sessionId !== undefined,
      kept: relayed.child.attachResult?.kept?.map((line) => line.name) ?? null
    })
    // Ended like any agent the host had to stop: the chat's turn settles and its next message
    // starts the agent again, reopening the session (with catch-up) as today.
    if (relayed.child.exited === null) {
      await relayed.managed.close().catch(() => undefined)
    }
    return refuse(new Error('agent_kept_running_unrestorable'))
  }
  // This launch's own files (a fresh config folder) go unused: the kept agent reads its first one.
  if (relayed?.reattached) {
    await launch.release?.().catch(() => undefined)
  }
  // The chat closed meanwhile: its agent ends here (during quit, a kept one goes back instead).
  if (relayed && input.abandoned()) {
    void relayed.managed.close().catch(() => undefined)
  }
  const { note: noteWithoutBridge, bridgeDir } = splitBridgeDirNote(
    relayed?.child.attachResult?.launchNote
  )
  const noted = splitAccountNote(noteWithoutBridge)
  // One launched with other MCP servers from Orca (one turned off since) lacks this launch's tools.
  const stale = acpKeptLaunchStale(launch, relayed?.reattached === true, noted.note)
  return (
    relayed && {
      ...relayed,
      turns,
      ...(stale ? { freshOwed: true as const } : {}),
      ...(relayed.reattached && noted.key !== undefined ? { keptAccountKey: noted.key } : {}),
      ...(relayed.reattached && bridgeDir !== undefined ? { keptBridgeDir: bridgeDir } : {})
    }
  )
}
