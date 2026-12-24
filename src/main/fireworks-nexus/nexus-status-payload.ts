import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import type {
  FireworksNexusCreditStanding,
  FireworksNexusHarnessStatus
} from '../../shared/agent-accounts/usage-credentials/fireworks-nexus-status'

const NexusHarnessSchema = lazyZodSchema(() =>
  z.object({
    id: z.string().min(1).max(64),
    enabled: z.boolean(),
    installed: z.boolean()
  })
)

const NexusCreditStandingSchema = lazyZodSchema(() =>
  z.object({
    status: z.enum(['available', 'depleted', 'unavailable', 'unconfirmed']),
    limit: z.enum(['monthly', 'session']),
    label: z.string().max(200),
    billingUrl: z.string().max(500).optional()
  })
)

const NexusStatusSchema = lazyZodSchema(() =>
  z.object({
    auth: z.object({
      signedIn: z.boolean().nullable(),
      email: z.string().max(320).optional(),
      accountId: z.string().max(200).optional(),
      reason: z.string().max(100).optional()
    }),
    keyExpiresAt: z.string().max(100).nullable().optional(),
    creditStanding: NexusCreditStandingSchema.nullable().optional(),
    perHarness: z.array(NexusHarnessSchema).max(64).optional()
  })
)

export type NexusStatusPayload = z.infer<typeof NexusStatusSchema>

export function parseNexusStatusPayload(stdout: string): NexusStatusPayload | null {
  try {
    const result = NexusStatusSchema.safeParse(JSON.parse(stdout))
    return result.success ? result.data : null
  } catch {
    return null
  }
}

export function mapNexusHarnesses(
  rows: NexusStatusPayload['perHarness']
): FireworksNexusHarnessStatus[] {
  return (rows ?? []).map((row) => ({
    id: row.id,
    enabled: row.enabled,
    installed: row.installed
  }))
}

export function mapNexusCreditStanding(
  standing: NexusStatusPayload['creditStanding']
): FireworksNexusCreditStanding | null {
  if (!standing) {
    return null
  }
  return {
    status: standing.status,
    limit: standing.limit,
    label: standing.label,
    ...(standing.billingUrl ? { billingUrl: standing.billingUrl } : {})
  }
}
