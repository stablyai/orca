import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import type { AcpDialect } from './acp-dialect'

const responseSchema = lazyZodSchema(() =>
  z.union([
    z.object({
      error: z.null().optional(),
      result: z.object({
        jobId: z.string().optional(),
        taskId: z.string().optional(),
        outcome: z.enum([
          'killed',
          'cancellation-requested',
          'already-finished',
          'already_exited',
          'not_found',
          'gone'
        ])
      })
    }),
    z.object({ result: z.null(), error: z.string() })
  ])
)

export const dshBackgroundTaskStop: NonNullable<AcpDialect['backgroundTaskStop']> = {
  probe: { method: '_dsh/job/kill', params: {} },
  lacksRoute: (error) => error.code === -32601,
  request: (sessionId, taskId) => ({
    method: '_dsh/job/kill',
    params: { sessionId, jobId: taskId, reason: 'Stopped by user in Orca' }
  }),
  response: (value, taskId) => {
    const parsed = responseSchema.safeParse(value)
    if (!parsed.success) {
      throw new Error('DSH returned an invalid background job kill response')
    }
    const { result } = parsed.data
    if (!result) {
      return 'refused'
    }
    const returnedId = result.jobId ?? result.taskId
    if (returnedId !== undefined && returnedId !== taskId) {
      throw new Error('DSH returned a mismatched background job kill response')
    }
    return result.outcome === 'killed' || result.outcome === 'cancellation-requested'
      ? 'killed'
      : 'gone'
  }
}
