import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

/** Keep newer kinds/audiences/refusal details readable like row state; the fact reader drops anything it cannot place. */
export const AgentSessionFailureFactSchema = lazyZodSchema(() =>
  z.object({
    kind: z.string().min(1),
    agent: z.string().optional(),
    detail: z.object({ text: z.string(), audience: z.string().min(1) }).optional(),
    refusal: z
      .object({ code: z.string().min(1), details: z.looseObject({}).optional() })
      .optional(),
    argumentProblem: z
      .object({ agent: z.string(), option: z.string(), problem: z.string() })
      .optional(),
    wslOffline: z.object({ distro: z.string(), place: z.string().optional() }).optional(),
    requestTimeout: z.looseObject({}).optional(),
    failedMcpServer: z.string().optional(),
    startProblem: z.looseObject({}).optional(),
    agentUpdate: z.string().max(64).optional(),
    modelConfirmedGone: z.literal(true).optional(),
    cliTooOld: z
      .object({
        model: z.string(),
        agent: z.string().optional(),
        minVersion: z.string().max(64).optional(),
        cliVersion: z.string().max(64).optional()
      })
      .optional(),
    agentSwitch: z.object({ toAgent: z.string(), cause: z.string() }).optional(),
    predictionPermissionDenied: z.literal(true).optional(),
    noSubscription: z.literal(true).optional(),
    modelRefused: z.literal(true).optional()
  })
)
