/** What the credential gateway counted for one account on one host; usage meters stay the provider's own. */
export type CredentialGatewayUsage = {
  agent: string
  accountId: string | null
  environmentId: string | null
  requests: number
  inputTokens: number
  outputTokens: number
  cachedInputTokens: number
  limited: number
  /** Epoch ms of the last usage limit's reset this account reported; null when none. */
  limitedUntil: number | null
  lastAt: number
}

type TokenCounts = Pick<
  CredentialGatewayUsage,
  'inputTokens' | 'outputTokens' | 'cachedInputTokens'
>

export type GatewayCountedRequest = {
  agent: string
  accountId: string | null
  grantId: string | null
  counts: TokenCounts
  limited: boolean
  at: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function numberAt(record: unknown, key: string): number {
  const value = isRecord(record) ? record[key] : undefined
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

/** Token counts in one usage object, Anthropic's or OpenAI's spelling. */
function countsOf(usage: unknown): TokenCounts {
  const details = isRecord(usage) ? usage.input_tokens_details : undefined
  return {
    inputTokens: numberAt(usage, 'input_tokens'),
    outputTokens: numberAt(usage, 'output_tokens'),
    cachedInputTokens:
      numberAt(usage, 'cache_read_input_tokens') +
      numberAt(usage, 'cache_creation_input_tokens') +
      numberAt(details, 'cached_tokens')
  }
}

function usageIn(event: unknown): unknown {
  if (!isRecord(event)) {
    return undefined
  }
  const nested = (key: string): unknown => {
    const inner = event[key]
    return isRecord(inner) ? inner.usage : undefined
  }
  // message_start carries message.usage, response.completed response.usage, the rest usage itself.
  return event.usage ?? nested('message') ?? nested('response')
}

/**
 * Reads usage from a response as it streams by, a JSON body or SSE `data:` lines, without holding
 * more than one line. Counts are summed: message_start's input and message_delta's output add up.
 */
export class CredentialGatewayUsageTap {
  private partial = ''
  private readonly counts: TokenCounts = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 }
  private body = ''
  private readonly maxBody = 1 << 20

  constructor(private readonly streaming: boolean) {}

  push(chunk: Buffer): void {
    const text = chunk.toString('utf8')
    if (!this.streaming) {
      if (this.body.length < this.maxBody) {
        this.body += text
      }
      return
    }
    const lines = (this.partial + text).split('\n')
    this.partial = lines.pop() ?? ''
    for (const line of lines) {
      this.readLine(line)
    }
  }

  finish(): TokenCounts {
    if (this.streaming) {
      this.readLine(this.partial)
    } else {
      this.add(this.parse(this.body))
    }
    return { ...this.counts }
  }

  private readLine(line: string): void {
    if (line.startsWith('data:') && line.includes('usage')) {
      this.add(this.parse(line.slice(5).trim()))
    }
  }

  private parse(text: string): unknown {
    try {
      return JSON.parse(text)
    } catch {
      return undefined
    }
  }

  private add(event: unknown): void {
    const usage = usageIn(event)
    if (usage === undefined) {
      return
    }
    const counts = countsOf(usage)
    this.counts.inputTokens += counts.inputTokens
    this.counts.outputTokens += counts.outputTokens
    this.counts.cachedInputTokens += counts.cachedInputTokens
  }
}

/** When a usage limit resets, from the provider's headers (epoch seconds, or seconds from now). */
export function usageLimitResetAt(
  headers: Readonly<Record<string, string | string[] | undefined>>,
  now: number = Date.now()
): number | null {
  let latest: number | null = null
  for (const [name, raw] of Object.entries(headers)) {
    const value = Number(Array.isArray(raw) ? raw[0] : raw)
    if (!Number.isFinite(value) || value <= 0) {
      continue
    }
    const key = name.toLowerCase()
    const at =
      key === 'retry-after' || key.endsWith('reset-after-seconds')
        ? now + value * 1000
        : key.startsWith('anthropic-ratelimit-unified') && key.endsWith('reset')
          ? value * 1000
          : null
    if (at !== null && (latest === null || at > latest)) {
      latest = at
    }
  }
  return latest
}

export class CredentialGatewayAccounting {
  private readonly rows = new Map<string, CredentialGatewayUsage>()

  /** `saved` rows from an earlier run; `onChange` keeps each updated row. */
  constructor(
    saved: readonly CredentialGatewayUsage[] = [],
    private readonly onChange: (row: CredentialGatewayUsage) => void = () => {},
    /** Each request as it is counted, with the grant it came under (per-day, per-origin usage). */
    private readonly onRequest: (request: GatewayCountedRequest) => void = () => {}
  ) {
    for (const row of saved) {
      this.rows.set(`${row.agent}\n${row.accountId ?? ''}\n${row.environmentId ?? ''}`, row)
    }
  }

  record(
    launch: {
      agent: string
      accountId: string | null
      environmentId: string | null
      grantId?: string | null
    },
    outcome: { counts: TokenCounts; limitedUntil?: number | null },
    now: number = Date.now()
  ): void {
    const key = `${launch.agent}\n${launch.accountId ?? ''}\n${launch.environmentId ?? ''}`
    const row = this.rows.get(key) ?? {
      agent: launch.agent,
      accountId: launch.accountId,
      environmentId: launch.environmentId,
      requests: 0,
      inputTokens: 0,
      outputTokens: 0,
      cachedInputTokens: 0,
      limited: 0,
      limitedUntil: null,
      lastAt: now
    }
    const next: CredentialGatewayUsage = {
      ...row,
      requests: row.requests + 1,
      inputTokens: row.inputTokens + outcome.counts.inputTokens,
      outputTokens: row.outputTokens + outcome.counts.outputTokens,
      cachedInputTokens: row.cachedInputTokens + outcome.counts.cachedInputTokens,
      limited: row.limited + (outcome.limitedUntil !== undefined ? 1 : 0),
      limitedUntil: outcome.limitedUntil !== undefined ? outcome.limitedUntil : row.limitedUntil,
      lastAt: now
    }
    this.rows.set(key, next)
    this.onChange(next)
    this.onRequest({
      agent: launch.agent,
      accountId: launch.accountId,
      grantId: launch.grantId ?? null,
      counts: outcome.counts,
      limited: outcome.limitedUntil !== undefined,
      at: now
    })
  }

  list(): CredentialGatewayUsage[] {
    return [...this.rows.values()]
  }
}
