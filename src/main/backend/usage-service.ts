import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { ClaudeUsageStore } from '../claude-usage/store'
import { CodexUsageStore } from '../codex-usage/store'
import { OpenCodeUsageStore } from '../opencode-usage/store'
import { MuseUsageStore } from '../muse-usage/store'
import type { UsageStoreHost } from '../usage/usage-store-host'
import { stopUsageScanWorker } from '../usage/scan-worker/usage-scan-worker-spawn'
import type { UsageProviderKey } from '../../shared/backend/backend-service-contract'
import type { ProviderApiSpend } from '../../shared/agent-usage/rate-limits/rate-limit-types'
import { formatLocalDay } from '../usage/reporting/range-query/usage-calendar-range'

const rangeSchema = lazyZodSchema(() =>
  z.object({
    scope: z.string().max(4096),
    range: z.string().max(128),
    limit: z.number().int().nonnegative().optional()
  })
)
const automationSchema = lazyZodSchema(() =>
  z.object({
    worktreeId: z.string().nullable(),
    terminalSessionId: z.string().nullable(),
    providerSessionId: z.string().nullable().optional(),
    startedAt: z.number().nullable(),
    completedAt: z.number().nullable()
  })
)
type Handler = (params: unknown) => unknown

type QueryStore<Scope, Range, Kind> = {
  whenLoaded(): Promise<void>
  getScanState(): { enabled: boolean }
  setEnabled(enabled: boolean): unknown
  refresh(force?: boolean): unknown
  getSnapshot(scope: Scope, range: Range, limit?: number): unknown
  getSummary(scope: Scope, range: Range): unknown
  getDaily(scope: Scope, range: Range): unknown
  getBreakdown(scope: Scope, range: Range, kind: Kind): unknown
  getRecentSessions(scope: Scope, range: Range, limit?: number): unknown
}

function registerUsageQueries<Scope extends string, Range extends string, Kind extends string>(
  handlers: Map<string, Handler>,
  prefix: UsageProviderKey,
  store: QueryStore<Scope, Range, Kind>,
  readTodaySpend?: () => Promise<Omit<ProviderApiSpend, 'day'>>
): void {
  const query =
    (fn: (scope: Scope, range: Range, limit?: number) => unknown): Handler =>
    (raw) => {
      const args = rangeSchema.parse(raw)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Each registered provider uses the same public scope/range contract; the generic preserves its query signature.
      return fn(args.scope as Scope, args.range as Range, args.limit)
    }
  handlers.set(`${prefix}:getScanState`, async () => {
    await store.whenLoaded()
    return store.getScanState()
  })
  if (readTodaySpend) {
    // Tracking off answers null without scanning; on, getSummary rescans incrementally at most every 5 minutes.
    handlers.set(`${prefix}:getApiSpend`, async (): Promise<ProviderApiSpend | null> => {
      await store.whenLoaded()
      if (!store.getScanState().enabled) {
        return null
      }
      return { day: formatLocalDay(new Date()), ...(await readTodaySpend()) }
    })
  }
  handlers.set(`${prefix}:setEnabled`, (raw) =>
    store.setEnabled(z.object({ enabled: z.boolean() }).parse(raw).enabled)
  )
  handlers.set(`${prefix}:refresh`, (raw) =>
    store.refresh(z.object({ force: z.boolean().optional() }).optional().parse(raw)?.force ?? false)
  )
  handlers.set(
    `${prefix}:getSnapshot`,
    query(async (scope, range, limit) => {
      await store.whenLoaded()
      return store.getSnapshot(scope, range, limit)
    })
  )
  handlers.set(
    `${prefix}:getSummary`,
    query((scope, range) => store.getSummary(scope, range))
  )
  handlers.set(
    `${prefix}:getDaily`,
    query((scope, range) => store.getDaily(scope, range))
  )
  handlers.set(
    `${prefix}:getRecentSessions`,
    query((scope, range, limit) => store.getRecentSessions(scope, range, limit))
  )
  handlers.set(`${prefix}:getBreakdown`, (raw) => {
    const args = rangeSchema.extend({ kind: z.string().max(128) }).parse(raw)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: These are the provider API arguments shared by all four registered query stores.
    return store.getBreakdown(args.scope as Scope, args.range as Range, args.kind as Kind)
  })
}

export function createUsageService(host: UsageStoreHost) {
  const stores = {
    claudeUsage: new ClaudeUsageStore(host),
    codexUsage: new CodexUsageStore(host),
    openCodeUsage: new OpenCodeUsageStore(host),
    museUsage: new MuseUsageStore(host)
  }
  const all = Object.values(stores)
  const handlers = new Map<string, Handler>()
  registerUsageQueries(handlers, 'claudeUsage', stores.claudeUsage, async () => {
    const s = await stores.claudeUsage.getSummary('all', 'today')
    return {
      costUsd: s.estimatedCostUsd,
      partlyUnpriced: s.hasUnpricedModels && s.estimatedCostUsd !== null,
      tokens: s.inputTokens + s.outputTokens + s.cacheReadTokens + s.cacheWriteTokens,
      pricesKnown: true
    }
  })
  registerUsageQueries(handlers, 'codexUsage', stores.codexUsage, async () => {
    const s = await stores.codexUsage.getSummary('all', 'today')
    return {
      costUsd: s.estimatedCostUsd,
      partlyUnpriced: s.hasUnpricedModels && s.estimatedCostUsd !== null,
      tokens: s.totalTokens,
      pricesKnown: true
    }
  })
  registerUsageQueries(handlers, 'openCodeUsage', stores.openCodeUsage)
  registerUsageQueries(handlers, 'museUsage', stores.museUsage, async () => {
    const { lastScanCompletedAt } = stores.museUsage.getScanState()
    // Muse rereads a growing log from its start, so its spend rescans at most hourly.
    if (lastScanCompletedAt === null || Date.now() - lastScanCompletedAt >= 60 * 60_000) {
      await stores.museUsage.refresh(false)
    }
    const s = stores.museUsage.getSnapshot('all', 'today', 0).summary
    return { costUsd: null, partlyUnpriced: false, tokens: s.totalTokens, pricesKnown: false }
  })
  let accepting = true
  const active = new Set<Promise<unknown>>()
  const stop = async (): Promise<void> => {
    accepting = false
    for (const store of all) {
      store.stopScanAdmission()
    }
    await ready
    await stopUsageScanWorker()
    await Promise.allSettled(active)
    await Promise.all(all.map((store) => store.settleScansForShutdown()))
    await Promise.all(all.map((store) => store.flush()))
    await stopUsageScanWorker()
  }
  const ready = Promise.resolve()
  const dispatch = async (
    method: string,
    params: unknown,
    privileged: boolean
  ): Promise<unknown> => {
    if (!accepting) {
      throw new Error('Usage service is stopping. Try again after Orca reconnects.')
    }
    if (privileged && method === 'claudeUsage:getAutomationRunUsage') {
      return stores.claudeUsage.getAutomationRunUsage(automationSchema.parse(params))
    }
    if (privileged && method === 'codexUsage:getAutomationRunUsage') {
      return stores.codexUsage.getAutomationRunUsage(automationSchema.parse(params))
    }
    const handler = handlers.get(method)
    if (!handler) {
      throw new Error('This usage operation is not supported.')
    }
    return handler(params)
  }
  return {
    ready,
    invoke(
      method: string,
      params: unknown,
      privileged: boolean,
      signal?: AbortSignal
    ): Promise<unknown> {
      const operation = ready.then(() => {
        signal?.throwIfAborted()
        return dispatch(method, params, privileged)
      })
      active.add(operation)
      void operation.finally(() => active.delete(operation)).catch(() => {})
      return operation
    },
    stop
  }
}
