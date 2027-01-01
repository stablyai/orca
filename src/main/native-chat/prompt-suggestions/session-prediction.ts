import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { open, writeFile, rm, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import * as z from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'

const tokens = lazyZodSchema(() => z.number().int().nonnegative())
const name = lazyZodSchema(() => z.string().min(1).max(256))
export const predictionUsageSchema = lazyZodSchema(() =>
  z.object({
    input: tokens.optional(),
    cacheRead: tokens.optional(),
    cacheWrite: tokens.optional(),
    output: tokens.optional(),
    reasoningTokens: tokens.optional(),
    cost: z
      .object({ total: z.number().nonnegative(), estimated: z.literal(true).optional() })
      .optional()
  })
)
export type PredictionUsage = z.infer<typeof predictionUsageSchema>
export function predictionMetrics(usage?: PredictionUsage) {
  const { input, cacheRead, cacheWrite } = usage ?? {}
  const total =
    input !== undefined && cacheRead !== undefined && cacheWrite !== undefined
      ? input + cacheRead + cacheWrite
      : undefined
  return {
    cacheHit: total && cacheRead !== undefined ? cacheRead / total : undefined,
    costUsd: usage?.cost?.total
  }
}

const anchor = lazyZodSchema(() =>
  z.object({
    version: z.literal(1),
    nonce: z.uuid(),
    session: name,
    provider: name,
    model: name,
    completedAt: tokens,
    usage: predictionUsageSchema.optional(),
    effort: z.string().max(32).optional()
  })
)
export const predictionResult = lazyZodSchema(() =>
  z.object({
    provider: name.optional(),
    model: name.optional(),
    text: z.string().max(500).optional(),
    usage: predictionUsageSchema.optional()
  })
)
const predictionReply = lazyZodSchema(() =>
  predictionResult.extend({
    id: z.uuid(),
    nonce: z.uuid(),
    version: z.literal(1)
  })
)
type PredictionResult = z.infer<typeof predictionResult>

export type PredictionSource = {
  sessionId: string
  turnId: string
  fence: number
  model?: string
  requestedAt?: number
  allowSession: boolean
  signal: AbortSignal
}

type PredictionTarget = {
  provider: string
  model: string
  effort?: string
  current: () => boolean
}

export type PredictionCapability =
  | { kind: 'blocked' }
  | {
      kind: 'native'
      provider: string
      model?: string
      effort?: string
      text?: string
      usage?: PredictionUsage
      current: () => boolean
      sample?: (signal: AbortSignal) => Promise<PredictionResult | null>
    }
  | (PredictionTarget & {
      kind: 'session' | 'isolated'
      completedAt: number
      context?: number
      previousUsage?: PredictionUsage
      sample: (signal: AbortSignal, summary?: string) => Promise<PredictionResult | null>
    })

type AdmittedPrediction = Exclude<PredictionCapability, { kind: 'blocked' }>
type PredictionOutcome = {
  actual?: string
  usage?: PredictionUsage
} & ({ status: 'ok'; text?: string } | { status: 'failed' | 'cancelled' | 'model-mismatch' })

/** Consume the offer once. A native push already contains the result. */
export async function consumePrediction(
  capability: AdmittedPrediction,
  signal: AbortSignal,
  summary?: string
): Promise<PredictionOutcome> {
  const result =
    capability.kind !== 'native'
      ? await capability.sample(signal, summary)
      : capability.sample
        ? await capability.sample(signal)
        : capability
  const actual = result?.provider && result.model ? `${result.provider}/${result.model}` : undefined
  const details = { actual, usage: result?.usage }
  if (signal.aborted || !capability.current()) {
    return { ...details, status: 'cancelled' }
  }
  if (!result || (!actual && capability.kind !== 'native')) {
    return { ...details, status: 'failed' }
  }
  if (
    (result.provider && result.provider !== capability.provider) ||
    (result.model && capability.model && result.model !== capability.model)
  ) {
    return { ...details, status: 'model-mismatch' }
  }
  return { ...details, status: 'ok', text: result.text }
}

// Use only the preceding primary response on this live route. A prediction never warms its own check.
export function warmPredictionPrefix(
  agent: string,
  usage?: PredictionUsage,
  context?: number
): boolean {
  const { input, cacheRead, cacheWrite, output } = usage ?? {}
  const allowance = agent === 'omp' || agent === 'pi' ? 1024 : 512
  if (
    input === undefined ||
    cacheRead === undefined ||
    cacheWrite === undefined ||
    output === undefined
  ) {
    return context !== undefined && context > 0 && context <= allowance
  }
  const total = input + cacheRead + cacheWrite
  if (total <= 0 || input + cacheWrite + output > allowance) {
    return false
  }
  const size = Math.max(total + output, context ?? 0)
  return size <= allowance || (cacheRead / total >= 0.95 && size - cacheRead <= allowance)
}

async function readPacket(path: string): Promise<unknown> {
  const flags =
    process.platform === 'win32'
      ? constants.O_RDONLY
      : constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
  const file = await open(path, flags).catch(() => null)
  if (!file) {
    return null
  }
  try {
    const info = await file.stat()
    if (!info.isFile() || !info.size || info.size > 8192) {
      return null
    }
    const { buffer, bytesRead } = await file.read({ length: info.size })
    return JSON.parse(buffer.toString('utf8', 0, bytesRead))
  } catch {
    return null
  } finally {
    await file.close()
  }
}

export async function privatePredictionCapability(
  directory: string,
  current: () => boolean,
  source: PredictionSource,
  session: string,
  expected = source.model
): Promise<PredictionCapability | null> {
  const readOffer = async () =>
    anchor.safeParse(await readPacket(join(directory, 'prediction.ready')))
  let ready = await readOffer()
  // The provider's settled hook may run just after the journal publishes completion.
  for (let attempt = 0; !ready.success && attempt < 4; attempt++) {
    await delay(30, undefined, { signal: source.signal })
    ready = await readOffer()
  }
  if (!current() || source.signal.aborted) {
    return { kind: 'blocked' }
  }
  if (!ready.success) {
    return null
  }
  const { model, provider, completedAt, usage, effort, nonce } = ready.data
  if (
    session !== ready.data.session ||
    completedAt > Date.now() ||
    (source.requestedAt !== undefined && completedAt < source.requestedAt) ||
    (expected && expected !== model && expected !== `${provider}/${model}`)
  ) {
    return { kind: 'blocked' }
  }
  return {
    kind: 'session',
    model,
    provider,
    completedAt,
    previousUsage: usage,
    effort,
    current,
    async sample(signal) {
      if (signal.aborted || !current()) {
        return null
      }
      const id = randomUUID()
      const base = join(directory, id)
      const expires = Date.now() + 15000
      const cancel = () => {
        void writeFile(`${base}.cancel`, '', { flag: 'wx', mode: 0o600 }).catch(() => {})
      }
      signal.addEventListener('abort', cancel, { once: true })
      try {
        await writeFile(`${base}.tmp`, JSON.stringify({ version: 1, nonce, id, expires }), {
          flag: 'wx',
          mode: 0o600
        })
        if (signal.aborted || !current()) {
          return null
        }
        await rename(`${base}.tmp`, `${base}.predict`)
        while (Date.now() < expires && current() && !signal.aborted) {
          const reply = await readPacket(`${base}.result`)
          if (reply) {
            const parsed = predictionReply.safeParse(reply)
            if (!parsed.success || parsed.data.id !== id || parsed.data.nonce !== nonce) {
              return null
            }
            return parsed.data
          }
          await delay(45, undefined, { signal })
        }
        cancel()
        return null
      } finally {
        signal.removeEventListener('abort', cancel)
        for (const suffix of ['.tmp', '.predict', '.result']) {
          await rm(base + suffix, { force: true }).catch(() => {})
        }
      }
    }
  }
}
