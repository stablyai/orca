export type AntigravitySummaryBatchReader = (
  dbPath: string,
  conversationIds: readonly string[]
) => Promise<Map<string, string> | null>

const PREFETCH_WINDOW = 256

type RootSummaryState = {
  unavailable: boolean
  orderedIds: readonly string[] | null
  indexById: Map<string, number> | null
  inFlightWindow: Promise<void> | null
  cache: Map<string, string | null>
}

/**
 * Lazily prefetch bounded windows of unresolved conversation IDs as the parser advances,
 * avoiding both single-ID query fragmentation and unbounded whole-root prefetches.
 */
export function createAntigravitySummaryWorkspaceLookup(
  readWorkspaces: AntigravitySummaryBatchReader,
  candidateIdsByHistoryPath?: ReadonlyMap<string, ReadonlySet<string>>
): (
  dbPath: string,
  sessionId: string,
  alreadyResolved: {
    byId: ReadonlyMap<string, string | null>
    workspaceUriPathById: ReadonlyMap<string, string | null>
  },
  historyPath: string
) => Promise<string | null> {
  const states = new Map<string, RootSummaryState>()

  async function fetchBatch(
    dbPath: string,
    state: RootSummaryState,
    ids: readonly string[]
  ): Promise<void> {
    try {
      const resolved = await readWorkspaces(dbPath, ids)
      if (resolved === null) {
        state.unavailable = true
        return
      }
      for (const id of ids) {
        state.cache.set(id, resolved.get(id) ?? null)
      }
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        throw error
      }
      state.unavailable = true
    }
  }

  function ensureOrderedIds(state: RootSummaryState, historyPath: string): void {
    if (state.orderedIds !== null) {
      return
    }
    const discovered = candidateIdsByHistoryPath?.get(historyPath)
    if (!discovered || discovered.size === 0) {
      state.orderedIds = []
      state.indexById = new Map()
      return
    }
    const list = [...discovered]
    const indexById = new Map<string, number>()
    for (let i = 0; i < list.length; i++) {
      indexById.set(list[i]!, i)
    }
    state.orderedIds = list
    state.indexById = indexById
  }

  function buildWindow(
    state: RootSummaryState,
    sessionId: string,
    alreadyResolved: {
      byId: ReadonlyMap<string, string | null>
      workspaceUriPathById: ReadonlyMap<string, string | null>
    }
  ): string[] {
    const windowIds: string[] = [sessionId]
    const list = state.orderedIds
    const startIndex = state.indexById?.get(sessionId)
    if (!list || startIndex === undefined) {
      return windowIds
    }
    for (let i = startIndex + 1; i < list.length && windowIds.length < PREFETCH_WINDOW; i++) {
      const id = list[i]!
      if (
        !alreadyResolved.byId.has(id) &&
        !alreadyResolved.workspaceUriPathById.has(id) &&
        !state.cache.has(id)
      ) {
        windowIds.push(id)
      }
    }
    return windowIds
  }

  return async (dbPath, sessionId, alreadyResolved, historyPath) => {
    let state = states.get(dbPath)
    if (!state) {
      state = {
        unavailable: false,
        orderedIds: null,
        indexById: null,
        inFlightWindow: null,
        cache: new Map()
      }
      states.set(dbPath, state)
    }
    if (state.cache.has(sessionId)) {
      return state.cache.get(sessionId) ?? null
    }
    if (state.unavailable) {
      return null
    }
    // Wait for any active window fetch first so concurrent batch members hit the populated cache.
    while (state.inFlightWindow) {
      await state.inFlightWindow
      if (state.cache.has(sessionId) || state.unavailable) {
        return state.cache.get(sessionId) ?? null
      }
    }
    ensureOrderedIds(state, historyPath)
    const windowIds = buildWindow(state, sessionId, alreadyResolved)
    const targetState = state
    const windowPromise = fetchBatch(dbPath, targetState, windowIds).finally(() => {
      if (targetState.inFlightWindow === windowPromise) {
        targetState.inFlightWindow = null
      }
    })
    targetState.inFlightWindow = windowPromise
    await windowPromise
    return targetState.cache.get(sessionId) ?? null
  }
}
