// Client for orca-cloud one-tap Managed Bots pairing handoff (POST /v1/telegram/pairings, GET /v1/telegram/pairings/:id).
import * as z from 'zod'
import type {
  TelegramPairingPollResponse,
  TelegramPairingStartResponse
} from '../../shared/connector-bot-telegram-contract'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import type { ConnectorCloud } from '../connector-cloud/connector-cloud'

const PAIRINGS_PATH = '/v1/telegram/pairings'
const TIMEOUT_MS = 15_000

const StartSchema = lazyZodSchema(() =>
  z.object({
    pairingId: z.string().min(1),
    suggestedUsername: z.string().min(1),
    deepLink: z.string().url(),
    expiresAt: z.number().int().positive()
  })
)

const PollSchema = lazyZodSchema(() =>
  z.discriminatedUnion('status', [
    z.object({ status: z.literal('pending'), expiresAt: z.number().int().positive().optional() }),
    z.object({
      status: z.literal('ready'),
      token: z.string().min(1),
      botUsername: z.string().min(1),
      ownerUserId: z.union([z.string().min(1), z.number().int().positive()]).transform(String),
      ownerName: z.string().optional(),
      ownerUsername: z.string().optional()
    }),
    z.object({ status: z.literal('expired') })
  ])
)

export type TelegramPairingClientResult<T> = { ok: true; value: T } | { ok: false; error: string }
export type TelegramPairingClient = {
  startPairing: (
    botName: string
  ) => Promise<TelegramPairingClientResult<TelegramPairingStartResponse>>
  pollPairing: (
    pairingId: string
  ) => Promise<TelegramPairingClientResult<TelegramPairingPollResponse>>
}

async function callCloud<TSchema extends z.ZodType>(
  cloud: () => Pick<ConnectorCloud, 'call'> | null,
  path: string,
  method: 'GET' | 'POST',
  body: unknown,
  schema: TSchema
): Promise<{ status: number | null; value?: z.infer<TSchema>; error?: string }> {
  const c = cloud()
  if (!c) {
    return { status: null, error: 'signed_out' }
  }
  const res = await c.call(path, body, schema, { method, timeoutMs: TIMEOUT_MS })
  return res.ok
    ? { status: 200, value: res.value }
    : { status: res.status, error: res.error ?? 'failed' }
}

export function createTelegramPairingClient(options: {
  cloud: () => Pick<ConnectorCloud, 'call'> | null
}): TelegramPairingClient {
  return {
    startPairing: async (botName) => {
      const r = await callCloud(options.cloud, PAIRINGS_PATH, 'POST', { botName }, StartSchema)
      return r.value ? { ok: true, value: r.value } : { ok: false, error: r.error ?? 'failed' }
    },
    pollPairing: async (pairingId) => {
      const path = `${PAIRINGS_PATH}/${encodeURIComponent(pairingId)}`
      const r = await callCloud(options.cloud, path, 'GET', undefined, PollSchema)
      if (r.status === 404 || r.status === 410) {
        return { ok: true, value: { status: 'expired' } }
      }
      return r.value ? { ok: true, value: r.value } : { ok: false, error: r.error ?? 'failed' }
    }
  }
}
