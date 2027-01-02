import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { ClaudeUsageStore } from '../claude-usage/store'
import { CodexUsageStore } from '../codex-usage/store'
import { OpenCodeUsageStore } from '../opencode-usage/store'
import { MuseUsageStore } from '../muse-usage/store'
import { PiUsageStore } from '../pi-usage/store'
import {
  formatLocalDay,
  getUsageRangeCutoff,
  type UsageCalendarRange
} from '../usage/reporting/range-query/usage-calendar-range'
import type { UsageStoreHost } from '../usage/usage-store-host'
import { stopUsageScanWorker } from '../usage/scan-worker/usage-scan-worker-spawn'
import type { UsageProviderKey } from '../../shared/backend/backend-service-contract'
import type { ProviderApiSpend } from '../../shared/agent-usage/rate-limits/rate-limit-types'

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
    completedAt: z.number().nullable(),
    claudeChatTurn: z
      .object({
        sessionId: z.string().min(1),
        promptUuid: z.string().min(1),
        replyUuid: z.string().min(1),
        startedAt: z.number().positive(),
        completedAt: z.number().positive()
      })
      .nullable()
      .optional()
  })
)
type Handler = (params: unknown) => unknown

type QueryStore<Scope, Range, Kind> = {
  whenLoaded(): Promise<void>
  getScanState(): { lastScanCompletedAt: number | null; lastScanError: string | null }
  setEnabled(enabled: boolean): unknown
  refresh(force?: boolean): unknown
  getSnapshot(scope: Scope, range: Range, limit?: number): { summary: { range: Range } }
  getSummary(scope: Scope, range: Range): unknown
  getDaily(scope: Scope, range: Range): unknown
  getBreakdown(scope: Scope, range: Range, kind: Kind): unknown
  getRecentSessions(scope: Scope, range: Range, limit?: number): unknown
}

function registerUsageQueries<
  Scope extends string,
  Range extends UsageCalendarRange,
  Kind extends string
>(
  handlers: Map<string, Handler>,
  prefix: UsageProviderKey,
  store: QueryStore<Scope, Range, Kind>,
  readTodaySpend?: () => Promise<ProviderApiSpend | null>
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
    handlers.set(`${prefix}:getApiSpend`, async () => {
      const spend = await readTodaySpend()
      const { lastScanCompletedAt, lastScanError } = store.getScanState()
      // Reject rather than answer null, which callers remember as tracking being off.
      if (
        spend &&
        (!lastScanCompletedAt ||
          (lastScanError && formatLocalDay(new Date(lastScanCompletedAt)) < spend.day))
      ) {
        throw new Error("Today's usage has not been scanned yet.")
      }
      return spend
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
      // The caller may be a calendar day ahead of or behind this host.
      const before = getUsageRangeCutoff(range)
      const first = store.getSnapshot(scope, range, limit)
      // Summary, daily rows and breakdowns must agree if this read crossed local midnight.
      const rangeStartDay = getUsageRangeCutoff(range)
      const snapshot = rangeStartDay === before ? first : store.getSnapshot(scope, range, limit)
      return {
        ...snapshot,
        summary: { ...snapshot.summary, rangeStartDay }
      }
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
    museUsage: new MuseUsageStore(host),
    piUsage: new PiUsageStore(host)
  }
  const all = Object.values(stores)
  const handlers = new Map<string, Handler>()
  registerUsageQueries(handlers, 'claudeUsage', stores.claudeUsage, async () => {
    const t = await stores.claudeUsage.getTodayTotals()
    return (
      t && {
        day: t.day,
        costUsd: t.estimatedCostUsd,
        partlyUnpriced: t.hasUnpricedModels && t.estimatedCostUsd !== null,
        tokens: t.tokens,
        pricesKnown: true
      }
    )
  })
  registerUsageQueries(handlers, 'codexUsage', stores.codexUsage, async () => {
    const t = await stores.codexUsage.getTodayTotals()
    return (
      t && {
        day: t.day,
        costUsd: t.estimatedCostUsd,
        partlyUnpriced: t.hasUnpricedModels && t.estimatedCostUsd !== null,
        tokens: t.tokens,
        pricesKnown: true
      }
    )
  })
  registerUsageQueries(handlers, 'openCodeUsage', stores.openCodeUsage, async () => {
    const t = await stores.openCodeUsage.getTodayTotals()
    // OpenCode records each message's cost; a model it can't price counts as $0, not unpriced.
    return (
      t && {
        day: t.day,
        costUsd: t.estimatedCostUsd,
        partlyUnpriced: false,
        tokens: t.tokens,
        pricesKnown: true
      }
    )
  })
  registerUsageQueries(handlers, 'museUsage', stores.museUsage, async () => {
    const t = await stores.museUsage.getTodayTotals()
    return (
      t && {
        day: t.day,
        costUsd: null,
        partlyUnpriced: false,
        tokens: t.tokens,
        pricesKnown: false
      }
    )
  })
  registerUsageQueries(handlers, 'piUsage', stores.piUsage, async () => {
    const t = await stores.piUsage.getTodayTotals()
    // Pi prices each response from its catalog; unpriced responses make the cost a lower bound.
    return (
      t && {
        day: t.day,
        costUsd: t.estimatedCostUsd,
        partlyUnpriced: t.hasUnpricedModels && t.estimatedCostUsd !== null,
        tokens: t.tokens,
        pricesKnown: true
      }
    )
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
