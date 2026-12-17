import { MAX_AGENT_SESSION_PROVIDER_HANDLE_LINKS } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type {
  ClaudeSession,
  ClaudeStructuredSessionAdapterDeps
} from '../claude-structured-session-state'
import { settleClaudeTurnEndWaiters } from './claude-request-end-wait'
import { isRootClaudeFrame } from './claude-turn-opening'

export type ClaudeHandleSnapshot = { providerSessionId: string; leafUuid: string | null }

/** Ordered handle writes (successor forks, turn-end leaves, the final write), newest last. */
export type ClaudeHandleWrite = ClaudeHandleSnapshot & { settled: Promise<void> }

/** A successor adopted after a reset, snapshotted when its init frame arrived. */
export type ClaudeProviderTransition = {
  providerSessionId: string
  predecessorId: string
  fence: number
}

/** Records the successor a verified in-CLI reset named, forked from `predecessorId` under exactly
 *  `fence`; 'refused' is permanent, a throw is retried at the next handle write. */
export type ClaudeProviderForkWriter = (
  input: ClaudeProviderTransition & { sessionId: string }
) => Promise<'forked' | 'refused'>

type ClaudeForkDeps = Pick<ClaudeStructuredSessionAdapterDeps, 'persistProviderFork'>

export function claudeTurnResumePointWriter(
  sessionId: string,
  sessions: ReadonlyMap<string, ClaudeSession>,
  deps: Pick<ClaudeStructuredSessionAdapterDeps, 'persistResumePoint' | 'persistProviderFork'>
) {
  return (
    session: ClaudeSession | null,
    message: Record<string, unknown>,
    atFrame: { leafUuid: string | null; providerSessionId: string | undefined }
  ): void => {
    if (session && message.type === 'result' && isRootClaudeFrame(message)) {
      persistClaudeTurnResumePoint(
        sessionId,
        session,
        deps,
        () => sessions.get(sessionId) === session,
        {
          providerSessionId: atFrame.providerSessionId ?? session.providerSessionId,
          leafUuid: atFrame.leafUuid
        }
      )
    }
  }
}

/** Serialize completed-turn cursor writes; persistence failures must not fail the turn. */
function persistClaudeTurnResumePoint(
  sessionId: string,
  session: ClaudeSession,
  deps: Pick<ClaudeStructuredSessionAdapterDeps, 'persistResumePoint' | 'persistProviderFork'>,
  isCurrent: () => boolean,
  snapshot: ClaudeHandleSnapshot
): void {
  // Ending a request never waits for optional history or durable bookkeeping.
  settleClaudeTurnEndWaiters(session)
  const translator = session.translator
  if (
    !session.initialization.history.covered ||
    !translator?.finalOutputAdmitted ||
    translator.currentTurnId !== null ||
    translator.pendingStreamedBlocks > 0
  ) {
    return
  }
  const persist = deps.persistResumePoint
  const { leafUuid } = snapshot
  if (
    leafUuid === null ||
    (session.resumePointWrite?.providerSessionId === snapshot.providerSessionId &&
      session.resumePointWrite.leafUuid === leafUuid)
  ) {
    return
  }
  const written = session.events
    ?.written?.()
    .catch((error: unknown) => ({ ok: false as const, error }))
  if (!written) {
    return
  }
  chainClaudeHandleWrite(
    session,
    snapshot,
    async () => {
      const result = await written
      if (!result.ok) {
        throw result.error
      }
      // Close and exit still consume this session's completed output after removing its owner.
      if (session.providerSessionId === snapshot.providerSessionId) {
        session.turnEndLeafUuid = leafUuid
      }
      if (!isCurrent() || !persist) {
        return
      }
      if (!(await commitClaudeProviderTransitions(sessionId, session, deps, snapshot))) {
        return
      }
      await persist({
        sessionId,
        providerSessionId: snapshot.providerSessionId,
        leafUuid,
        fence: session.fence
      })
      notePersistedClaudeHandle(session, snapshot)
    },
    (error) =>
      console.warn('[claude-resume-point] turn-end resume point was not persisted:', {
        sessionId,
        leafUuid,
        error
      })
  )
}

/** Append `step` to the session's ordered handle writes; the returned promise never rejects. */
function chainClaudeHandleWrite(
  session: ClaudeSession,
  snapshot: ClaudeHandleSnapshot,
  step: () => Promise<void>,
  onError: (error: unknown) => void
): Promise<void> {
  const previous = session.resumePointWrite?.settled ?? Promise.resolve()
  const write: ClaudeHandleWrite = {
    ...snapshot,
    settled: previous.then(step).catch((error: unknown) => {
      onError(error)
      // Allow retry at the next turn end even if the leaf stays unchanged.
      if (session.resumePointWrite === write) {
        session.resumePointWrite = undefined
      }
    })
  }
  session.resumePointWrite = write
  return write.settled
}

/** Follow the successor a verified reset named: the live Run moves now, its fork joins the tail. */
export function adoptClaudeSuccessor(
  sessionId: string,
  session: ClaudeSession,
  successor: string,
  deps: ClaudeForkDeps,
  track?: (write: Promise<void>) => void
): void {
  const predecessorId = session.providerSessionId
  session.providerSessionId = successor
  session.leafUuid = null
  session.turnEndLeafUuid = null
  if (session.providerHandleRefused) {
    return
  }
  const pending = (session.providerTransitions ??= [])
  if (pending.length >= MAX_AGENT_SESSION_PROVIDER_HANDLE_LINKS) {
    refuseClaudeProviderHandles(sessionId, session)
    return
  }
  pending.push({ providerSessionId: successor, predecessorId, fence: session.fence })
  const snapshot = { providerSessionId: successor, leafUuid: null }
  // Built before the optional call: `track?.(…)` would skip evaluating its argument.
  const write = chainClaudeHandleWrite(
    session,
    snapshot,
    async () => {
      await commitClaudeProviderTransitions(sessionId, session, deps, snapshot)
    },
    (error) =>
      console.warn('[claude-resume-point] adopted Claude session was not persisted:', {
        sessionId,
        providerSessionId: successor,
        error
      })
  )
  track?.(write)
}

function refuseClaudeProviderHandles(sessionId: string, session: ClaudeSession): void {
  if (session.providerHandleRefused) {
    return
  }
  session.providerHandleRefused = true
  session.providerTransitions = []
  console.warn(
    '[claude-resume-point] Claude moved to a session Orca cannot record; a restart resumes the earlier one:',
    { sessionId, providerSessionId: session.providerSessionId }
  )
}

/** Fork every pending successor up to `snapshot`'s, oldest first; true once it is the durable root. */
async function commitClaudeProviderTransitions(
  sessionId: string,
  session: ClaudeSession,
  deps: ClaudeForkDeps,
  snapshot: ClaudeHandleSnapshot
): Promise<boolean> {
  const pending = session.providerTransitions ?? []
  const waiting = (): boolean =>
    pending.some((transition) => transition.providerSessionId === snapshot.providerSessionId)
  while (!session.providerHandleRefused && waiting()) {
    const outcome = deps.persistProviderFork
      ? await deps.persistProviderFork({ sessionId, ...pending[0]! })
      : 'refused'
    if (outcome === 'refused') {
      refuseClaudeProviderHandles(sessionId, session)
    } else {
      pending.shift()
    }
  }
  return !session.providerHandleRefused && !waiting()
}

/** Last tail step: writes the (id, turn-end leaf) read once earlier writes settled. A final write is
 *  not turn work, so a turn-less session's exit keeps its startup-failure classification. */
export function claudeFinalHandleWrite(
  sessionId: string,
  session: ClaudeSession,
  deps: Pick<ClaudeStructuredSessionAdapterDeps, 'persistHandle' | 'persistProviderFork'>,
  onError: (error: unknown) => void,
  onWritten?: (handle: ClaudeHandleSnapshot & { sessionId: string; fence: number }) => void
): Promise<void> {
  const prior = session.resumePointWrite
  const settled = chainClaudeHandleWrite(
    session,
    { providerSessionId: session.providerSessionId, leafUuid: session.turnEndLeafUuid },
    async () => {
      const snapshot = {
        providerSessionId: session.providerSessionId,
        leafUuid: session.turnEndLeafUuid
      }
      if (!(await commitClaudeProviderTransitions(sessionId, session, deps, snapshot))) {
        return
      }
      if (claudeHandleMatchesPersisted(session, snapshot)) {
        return
      }
      const handle = { sessionId, ...snapshot, fence: session.fence }
      if (deps.persistHandle) {
        await deps.persistHandle(handle)
        notePersistedClaudeHandle(session, snapshot)
      }
      onWritten?.(handle)
    },
    onError
  )
  const write = session.resumePointWrite
  return settled.then(() => {
    if (session.resumePointWrite === write) {
      session.resumePointWrite = prior
    }
  })
}

/** A dispatch or a turn end since launch; without either, acquisition's saved cursor is still current. */
export function claudeSessionHasTurnWork(
  session: Pick<
    ClaudeSession,
    'dispatchSequence' | 'resumePointWrite' | 'turnEndLeafUuid' | 'initialization'
  >
): boolean {
  return (
    session.dispatchSequence !== 0 ||
    session.resumePointWrite !== undefined ||
    session.turnEndLeafUuid !== session.initialization.history.leafUuid
  )
}

const claudeHandleMatchesPersisted = (
  session: ClaudeSession,
  snapshot: ClaudeHandleSnapshot
): boolean =>
  session.persistedHandle?.providerSessionId === snapshot.providerSessionId &&
  session.persistedHandle.leafUuid === snapshot.leafUuid

const notePersistedClaudeHandle = (
  session: ClaudeSession,
  snapshot: ClaudeHandleSnapshot
): void => {
  session.persistedHandle = { ...snapshot }
}
