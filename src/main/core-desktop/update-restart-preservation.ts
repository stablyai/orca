import {
  preserveAgentAuthBeforeRestart,
  type CodexRuntimeAuthSync
} from '../providers/accounts/agent-auth-restart-preservation'
import type { Store } from '../persistence/loading-store/store'

// Bounded retry keeps transient flush failures from discarding unsaved state.
const CHECKPOINT_RETRY_DELAY_MS = 500

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

// Save agent auth before checkpointing the store on desktop and headless restarts.
export async function preserveStateBeforeUpdateRestart({
  codexRuntimeHome,
  store
}: {
  codexRuntimeHome: CodexRuntimeAuthSync | null | undefined
  store: Pick<Store, 'flushPendingOrThrowAsync'>
}): Promise<void> {
  await preserveAgentAuthBeforeRestart({ codexRuntimeHome, store })
  // A failed checkpoint must not abort the update: quit-and-install callers treat any
  // rejection as "abort the install", which restarts the old build and loops the update.
  // Retry once for transient failures; a persistent rejection still continues the
  // install, since looping forever on the old build loses everything anyway.
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      await store.flushPendingOrThrowAsync({ fullCheckpoint: true })
      return
    } catch (error) {
      if (attempt === 1) {
        await sleep(CHECKPOINT_RETRY_DELAY_MS)
        continue
      }
      console.warn(
        `[agent-auth-restart] Store checkpoint failed after retry (${
          error instanceof Error ? error.name || 'Error' : typeof error
        }); continuing restart/update with unsaved state at risk`
      )
    }
  }
}
