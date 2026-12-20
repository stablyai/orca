import type {
  ClaudeSession,
  ClaudeStructuredSessionAdapterDeps
} from '../claude-structured-session-state'
import { settleClaudeTurnEndWaiters } from './claude-request-end-wait'
import { isRootClaudeFrame } from './claude-turn-opening'

export function claudeTurnResumePointWriter(
  sessionId: string,
  sessions: ReadonlyMap<string, ClaudeSession>,
  deps: Pick<ClaudeStructuredSessionAdapterDeps, 'persistResumePoint'>
) {
  return (
    session: ClaudeSession | null,
    message: Record<string, unknown>,
    leafUuid: string | null
  ): void => {
    if (session && message.type === 'result' && isRootClaudeFrame(message)) {
      persistClaudeTurnResumePoint(
        sessionId,
        session,
        deps,
        () => sessions.get(sessionId) === session,
        leafUuid
      )
    }
  }
}

/** Serialize completed-turn cursor writes; persistence failures must not fail the turn. */
function persistClaudeTurnResumePoint(
  sessionId: string,
  session: ClaudeSession,
  deps: Pick<ClaudeStructuredSessionAdapterDeps, 'persistResumePoint'>,
  isCurrent: () => boolean,
  leafUuid: string | null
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
  if (leafUuid === null || session.resumePointWrite?.leafUuid === leafUuid) {
    return
  }
  const written = session.events
    ?.written?.()
    .catch((error: unknown) => ({ ok: false as const, error }))
  if (!written) {
    return
  }
  const previous = session.resumePointWrite?.settled ?? Promise.resolve()
  const write: NonNullable<ClaudeSession['resumePointWrite']> = {
    leafUuid,
    settled: previous
      .then(async () => {
        const result = await written
        if (!result.ok) {
          throw result.error
        }
        // Close and exit still consume this session's completed output after removing its owner.
        session.turnEndLeafUuid = leafUuid
        if (!isCurrent() || !persist) {
          return
        }
        await persist({
          sessionId,
          providerSessionId: session.providerSessionId,
          leafUuid,
          fence: session.fence
        })
        notePersistedClaudeHandle(session, leafUuid)
      })
      .catch((error: unknown) => {
        console.warn('[claude-resume-point] turn-end resume point was not persisted:', {
          sessionId,
          leafUuid,
          error
        })
        // Allow retry at the next turn end even if the leaf stays unchanged.
        if (session.resumePointWrite === write) {
          session.resumePointWrite = undefined
        }
      })
  }
  session.resumePointWrite = write
}

/** An open imported the transcript through `leafUuid`: later opens read on from it, as from a turn end. */
export async function adoptClaudeImportedResumePoint(
  sessionId: string,
  session: ClaudeSession,
  deps: Pick<ClaudeStructuredSessionAdapterDeps, 'persistResumePoint'>,
  leafUuid: string
): Promise<void> {
  // Both move, so this reads as no turn work; close and exit save it if the write below fails.
  session.initialization.history.leafUuid = leafUuid
  session.turnEndLeafUuid = leafUuid
  try {
    await deps.persistResumePoint?.({
      sessionId,
      providerSessionId: session.providerSessionId,
      leafUuid,
      fence: session.fence
    })
    if (deps.persistResumePoint) {
      notePersistedClaudeHandle(session, leafUuid)
    }
  } catch (error) {
    console.warn('[claude-resume-point] imported resume point was not persisted:', {
      sessionId,
      leafUuid,
      error
    })
  }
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

/** Drain turn-end writes before close or exit persists the final cursor. */
export async function settledClaudeTurnEndLeaf(session: ClaudeSession): Promise<string | null> {
  await session.resumePointWrite?.settled
  return session.turnEndLeafUuid
}

export const claudeHandleMatchesPersisted = (
  session: ClaudeSession,
  leafUuid: string | null
): boolean =>
  session.persistedHandle?.providerSessionId === session.providerSessionId &&
  session.persistedHandle.leafUuid === leafUuid

export const notePersistedClaudeHandle = (
  session: ClaudeSession,
  leafUuid: string | null
): void => {
  session.persistedHandle = { providerSessionId: session.providerSessionId, leafUuid }
}
