// A bot's record waits out a save delay, while a move's own record is on disk at once. What a step
// changed is written first, so a crash never leaves a move past a step its bot didn't take.
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'

export async function saveBotMoveChanges(runtime: OrcaRuntimeService): Promise<void> {
  await runtime.parts.host
    .requireStore()
    .flushPendingOrThrowAsync({ drainToStableGeneration: false })
}
