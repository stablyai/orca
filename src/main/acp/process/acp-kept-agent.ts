import { createHash } from 'node:crypto'
import { takeAcpKeptVersionSkip } from '../launch/acp-launch-version'
import { acpKeptAuthDiffers, acpKeptToolsDiffer, acpLaunchNote } from './acp-kept-launch-permission'
import {
  launchRelayedProviderProcess,
  type ProviderRelayLaunch,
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
import { acpLaunchAccountKey } from '../launch/acp-structured-launch-preparation'
import { acpKeptAgent, acpRelayKeep, restorableAcpSession } from './acp-kept-agent-state'

export {
  acpKeptAgent,
  restorableAcpSession,
  type AcpKeptAgent,
  type AcpKeptUpdate
} from './acp-kept-agent-state'

/** A pid's start time; a kept agent that ended while Orca was closed still hands on its output,
 *  under a start time no live process has, so recovery never mistakes another one for it. */
export const keptAcpStartTime =
  (relayed: AcpRelayedProcess | null, read = readProcessStartTimeMs) =>
  async (pid: number): Promise<number | null> =>
    relayed && (relayed.child.exited ?? relayed.child.attachResult?.exit) ? 0 : await read(pid)

/** Where agy reads its sign-in from: Orca's saved key, project and location, the shell's, and a
 *  gateway or ADC sign-in on agy's own home. */
const AGY_SIGN_IN_ENV = /^(GEMINI_|GOOGLE_|CLOUDSDK_|AGY_LLM_GATEWAY_|AGY_ADC_AUTH$|AGY_ACCOUNT$)/i

/** A short digest of the sign-in a launch hands agy (its setting and the variables carrying the
 *  key and project); it says nothing of the key itself. */
function acpLaunchAuthDigest(
  launch: Pick<AcpStructuredLaunch, 'antigravityChatAuth' | 'env' | 'envToDelete' | 'spec'>
): string | undefined {
  if (launch.spec.agent !== 'antigravity') {
    return undefined
  }
  const signIn = Object.entries(launch.env)
    .filter(([key]) => AGY_SIGN_IN_ENV.test(key) && !launch.envToDelete.includes(key))
    .sort(([a], [b]) => (a < b ? -1 : 1))
  return createHash('sha256')
    .update(JSON.stringify([launch.antigravityChatAuth ?? null, signIn]))
    .digest('hex')
    .slice(0, 12)
}

/** A relayed ACP agent with the prompt turns its ack floor reads. */
export type AcpRelayedProcess = RelayedProviderProcess & {
  turns: AcpRelayTurns
  /** Reattached for a launch whose app-bound tools it lacks: the next send goes to a fresh agent. */
  freshOwed?: true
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
    | 'env'
    | 'envToDelete'
    | 'preparedAccount'
    | 'kept'
  >,
  processLaunch: ProviderProcessLaunch,
  /** Right before the host spawns a fresh agent (see `ProviderRelayLaunch.beforeSpawn`); gives the
   *  account preparation it spawns on. */
  beforeSpawn?: () => Promise<AcpStructuredLaunch['preparedAccount']>
): Promise<AcpRelayedProcess | null> {
  const { spec } = input.deps
  const versionSkipped = takeAcpKeptVersionSkip(input.acquire.identity.sessionId)
  if (!acpSpecRelays(spec)) {
    return null
  }
  // Grants no daemon start holds end with this app and a tool-free run's folder goes with its launch,
  // so neither starts a kept agent; the chat's kept one is still reattached, never a second beside
  // it, and owes a fresh agent at its next send.
  const appBound = launch.appBoundGrants === true || launch.toolFree !== undefined
  // A saved key or project changed while Orca was closed reaches only a fresh agent.
  const auth = acpLaunchAuthDigest(launch)
  const refuse = async (refused: unknown): Promise<never> => {
    // Nothing of this launch ran, so its files go.
    await launch.release?.().catch(() => undefined)
    throw new AgentSessionPreSpawnError(refused)
  }
  // Answers to this app's own requests pass a reattach's hold; everything else waits for the chat.
  let floor = Number.POSITIVE_INFINITY
  const { turns, continuation, ackFloor } = acpRelayFloors(Boolean(spec.dialect.childSessionStop))
  const noteFor = (preparedAccount: AcpStructuredLaunch['preparedAccount']) =>
    acpLaunchNote(launch.fullAccess, launch.toolsKey, {
      ...(launch.spec.launchAccount
        ? {
            account:
              acpLaunchAccountKey(preparedAccount ? { ...launch, preparedAccount } : launch) ?? null
          }
        : {}),
      ...(auth === undefined ? {} : { auth })
    })
  const keep = acpRelayKeep(spec.dialect)
  const relay: ProviderRelayLaunch = {
    chatKey: input.acquire.identity.sessionId,
    markers: { ...acpRelayWorkMarkers(spec.agent), ackFloor, continuation },
    keep: {
      ...keep,
      // An agent whose saved accounts share one login says which it launched on, so a later app
      // waits for it to exit before trusting that login again.
      note: noteFor(launch.preparedAccount)
    },
    passWhileHeld: (line) => isJsonRpcAnswerAbove(line, floor),
    ...(beforeSpawn
      ? {
          // The account is prepared again right before the spawn, so the note names the login
          // the agent actually starts on.
          beforeSpawn: async () => {
            relay.keep = { ...keep, note: noteFor(await beforeSpawn()) }
          }
        }
      : {}),
    // Without its program only the kept agent can run.
    ...(appBound || launch.kept === 'only' ? { only: 'reattach' as const } : {})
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
  // One launched with other MCP servers from Orca (one turned off since) lacks this launch's tools.
  const note = relayed?.child.attachResult?.launchNote
  const stale =
    appBound ||
    (relayed?.reattached === true &&
      (acpKeptToolsDiffer(note, launch.toolsKey) ||
        acpKeptAuthDiffers(note, auth) ||
        (launch.resume &&
          launch.spec.conversationBackend?.movedBeforeResume?.(launch.resume.cursor, launch))))
  return relayed && { ...relayed, turns, ...(stale ? { freshOwed: true as const } : {}) }
}
