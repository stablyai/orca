import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { SessionUpdate } from '../../acp/generated/acp-protocol.generated'
import type { OpenCodeServerHttp } from './opencode-server-http'
import {
  openCodeHistoryUpdates,
  openCodeMessage,
  openCodeServerModel,
  openCodeModelId,
  type openCodeServerSession
} from './opencode-server-updates'

const page = lazyZodSchema(() =>
  z.object({
    data: z.array(openCodeMessage),
    cursor: z.object({ next: z.string().nullish() })
  })
)
const modelListing = lazyZodSchema(() =>
  z.array(
    openCodeServerModel.extend({
      name: z.string(),
      enabled: z.boolean().optional(),
      variants: z.array(z.object({ id: z.string() })).optional()
    })
  )
)
export type OpenCodeServerModels = z.infer<typeof modelListing>

export async function readOpenCodeServerModels(
  http: OpenCodeServerHttp,
  cwd?: string
): Promise<OpenCodeServerModels> {
  const query = cwd ? `?${new URLSearchParams({ 'location[directory]': cwd })}` : ''
  return modelListing.parse(await http.json('GET', `/api/model${query}`))
}

export async function readOpenCodeServerModelState(
  http: OpenCodeServerHttp,
  session: z.infer<typeof openCodeServerSession>
) {
  const current = session.model
  if (!current) {
    return undefined
  }
  const models = await readOpenCodeServerModels(http, session.location.directory)
  return {
    currentModelId: openCodeModelId({ ...current, variant: undefined }),
    availableModels: models
      .filter((model) => model.enabled !== false)
      .map((model) => ({ modelId: openCodeModelId(model), name: model.name }))
  }
}

export async function readOpenCodeServerHistory(
  http: OpenCodeServerHttp,
  id: string,
  emit: (update: SessionUpdate, metadata: Record<string, unknown>) => void,
  onMessage?: (message: z.infer<typeof openCodeMessage>) => boolean
): Promise<void> {
  let query = new URLSearchParams({ order: 'asc', limit: '100' })
  for (let pageNumber = 0; pageNumber < 200; pageNumber++) {
    const result = page.parse(await http.raw('GET', `/api/session/${id}/message?${query}`))
    for (const message of result.data) {
      if (onMessage?.(message) === false) {
        continue
      }
      for (const update of openCodeHistoryUpdates(message)) {
        emit(update, {
          isReplay: true,
          ...(message.time ? { agentTimestampMs: message.time.created } : {})
        })
      }
    }
    if (!result.cursor.next) {
      return
    }
    query = new URLSearchParams({ cursor: result.cursor.next, limit: '100' })
  }
  throw new Error('OpenCode server history exceeded its page limit')
}
