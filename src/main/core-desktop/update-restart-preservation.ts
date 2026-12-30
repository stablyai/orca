import {
  preserveAgentAuthBeforeRestart,
  type CodexRuntimeAuthSync
} from '../providers/accounts/agent-auth-restart-preservation'
import type { Store } from '../persistence/loading-store/store'

// Save agent auth before checkpointing the store on desktop and headless restarts.
export async function preserveStateBeforeUpdateRestart({
  codexRuntimeHome,
  store,
  pureClientPartitions
}: {
  codexRuntimeHome: CodexRuntimeAuthSync | null | undefined
  store: Pick<Store, 'flushPendingOrThrowAsync'>
  pureClientPartitions?: {
    ready: () => Promise<void>
    overlay: { flushPendingOrThrow: () => void }
  }
}): Promise<void> {
  await preserveAgentAuthBeforeRestart({ codexRuntimeHome, store })
  await Promise.all([
    store.flushPendingOrThrowAsync({ fullCheckpoint: true }),
    pureClientPartitions
      ? pureClientPartitions.ready().then(() => pureClientPartitions.overlay.flushPendingOrThrow())
      : Promise.resolve()
  ])
}
