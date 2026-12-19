import { z } from 'zod'
import { mapWithConcurrency } from '../../../../../shared/concurrency/map-with-concurrency'
import { lazyZodSchema } from '../../../../../shared/schema/lazy-zod-schema'

const TERMINAL_COUNT_TIMEOUT_MS = 5_000
const TERMINAL_COUNT_CONCURRENCY = 4

// Only what the count reads from each terminal.
const TerminalLivenessSchema = lazyZodSchema(() =>
  z.object({
    terminals: z.array(
      z.object({
        connected: z.boolean(),
        exitCause: z.unknown().optional(),
        verdict: z.string().optional()
      })
    )
  })
)

export type PairedServerTerminalCall = (
  environmentId: string,
  method: string,
  params: unknown,
  timeoutMs: number
) => Promise<unknown>

/** Live terminals on each server, asked of the server itself: terminals opened there with
 *  `--environment` leave no record here. Null when the server did not answer in time. */
export async function countLiveServerTerminals(
  call: PairedServerTerminalCall,
  environmentIds: readonly string[]
): Promise<Map<string, number | null>> {
  const counts = await mapWithConcurrency(
    environmentIds,
    TERMINAL_COUNT_CONCURRENCY,
    async (environmentId) => {
      try {
        const list = TerminalLivenessSchema.parse(
          await call(
            environmentId,
            'terminal.list',
            { limit: 1000, includePreview: false, includeVisualLayouts: false },
            TERMINAL_COUNT_TIMEOUT_MS
          )
        )
        return list.terminals.filter(
          (terminal) =>
            terminal.connected && terminal.exitCause === undefined && terminal.verdict !== 'exited'
        ).length
      } catch {
        return null
      }
    }
  )
  return new Map(environmentIds.map((environmentId, index) => [environmentId, counts[index]]))
}
