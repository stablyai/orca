import {
  preserveAgentAuthBeforeRestart,
  type CodexRuntimeAuthSync
} from '../providers/accounts/agent-auth-restart-preservation'
import type { Store } from '../persistence/loading-store/store'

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
  try {
    await store.flushPendingOrThrowAsync({ fullCheckpoint: true })
  } catch (error) {
    console.warn(
      `[agent-auth-restart] Store checkpoint failed (${
        error instanceof Error ? error.name || 'Error' : typeof error
      }); continuing restart/update`
    )
  }
}
