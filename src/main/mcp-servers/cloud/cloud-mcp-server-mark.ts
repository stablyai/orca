// The mark on a host-list entry that Orca Cloud gives a cloud workspace's run (cloud-mcp-server-sync.ts).
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'

/** The Orca Cloud server it stands for, the definition last applied, and whose it is (team or member). */
const CloudMarkSchema = lazyZodSchema(() =>
  z.object({ id: z.string(), definition: z.string(), owner: z.enum(['org', 'you']) })
)
export type CloudMark = z.infer<typeof CloudMarkSchema>

export const cloudMarkOf = (extras: Record<string, unknown>): CloudMark | null =>
  CloudMarkSchema.safeParse(extras.orcaCloud).data ?? null

/** Shown and guarded like a plugin's entry: its source decides the address, only switches change here. */
export const ORCA_CLOUD_SOURCE = { key: 'orca-cloud', name: 'Orca Cloud' } as const
