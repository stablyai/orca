// A signed-in Grok 1.x that can't refetch an old models_cache.json still answers, with its short built-in list.

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { resolveGrokHomeDir } from '#shared/agent-hook-listener/providers/grok/grok-session-paths'
import type { InitializeResponse } from '../acp/generated/acp-protocol.generated'

const GROK_MODELS_CACHE_TTL_MS = 5 * 60_000

const signedInSchema = lazyZodSchema(() =>
  z.object({ agentVersion: z.string(), defaultAuthMethodId: z.literal('cached_token') })
)
const modelsCacheSchema = lazyZodSchema(() =>
  z.object({ fetched_at: z.string(), grok_version: z.string(), auth_method: z.literal('session') })
)

/** Whether the list came from Grok's built-in rows: its cache was already stale at `startedAt` and still is. */
export async function isGrokOfflineModelList(
  initialized: InitializeResponse,
  launch: { env: Readonly<Record<string, string>>; homePath: string; startedAt: number }
): Promise<boolean> {
  const signedIn = signedInSchema.safeParse(initialized._meta)
  if (!signedIn.success) {
    return false
  }
  const file = join(resolveGrokHomeDir(launch.env, launch.homePath), 'models_cache.json')
  try {
    const cache = modelsCacheSchema.parse(JSON.parse(await readFile(file, 'utf8')))
    // Another release's file (1.x's, beside 2.x) says nothing about this listing.
    return (
      cache.grok_version === signedIn.data.agentVersion &&
      launch.startedAt - Date.parse(cache.fetched_at) > GROK_MODELS_CACHE_TTL_MS
    )
  } catch {
    return false
  }
}
