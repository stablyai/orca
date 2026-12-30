import { useEffect, useState } from 'react'
import * as z from 'zod'
import type { ManagedRuntimeInstallState } from '../../../../../src/shared/agent-launch/installation/managed-runtime-install'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'

export type MobileManagedInstall = Pick<
  ManagedRuntimeInstallState,
  'available' | 'source' | 'downloadBytes'
> & {
  operation: Pick<
    NonNullable<ManagedRuntimeInstallState['operation']>,
    'id' | 'kind' | 'phase' | 'downloadedBytes' | 'totalBytes' | 'error'
  > | null
}

const stateSchema: z.ZodType<MobileManagedInstall> = z.object({
  available: z.boolean(),
  source: z.enum(['managed', 'external']).nullable(),
  downloadBytes: z.number().optional(),
  operation: z
    .object({
      id: z.string(),
      kind: z.enum(['install', 'remove']),
      phase: z.enum([
        'downloading',
        'extracting',
        'verifying',
        'removing',
        'succeeded',
        'failed',
        'cancelled'
      ]),
      downloadedBytes: z.number(),
      totalBytes: z.number().nullable(),
      error: z.string().optional()
    })
    .nullable()
})

/** Orca's own install of `agent` on the chat's host, followed while shown; null until the host says. */
export function useMobileManagedInstall(
  client: RpcClient | null,
  agent: string,
  shown: boolean
): MobileManagedInstall | null {
  const [held, setHeld] = useState<{
    client: RpcClient
    agent: string
    state: MobileManagedInstall
  } | null>(null)
  useEffect(() => {
    if (!client || !shown) {
      return
    }
    return client.subscribe('managedRuntime.subscribe', { agent }, (frame) => {
      const parsed = stateSchema.safeParse(frame)
      if (parsed.success) {
        setHeld({ client, agent, state: parsed.data })
      }
    })
  }, [client, agent, shown])
  return shown && held?.client === client && held.agent === agent ? held.state : null
}
