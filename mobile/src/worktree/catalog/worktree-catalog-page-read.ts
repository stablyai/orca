import { waitForPromiseWithSignal } from '../../../../src/shared/concurrency/abort-signal-reason'
import { isLogicalClientCutoverError } from '../../transport/connection/logical-client-cutover-error'
import { isRpcDeliveryUnknown } from '../../transport/rpc/rpc-delivery-ambiguity'
import { isRpcRequestDeadline } from '../../transport/rpc/rpc-request-budget'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { Worktree } from '../workspace-list/workspace-list-types'
import { worktreeCatalogPageRead } from './worktree-catalog-operations'
import { rebuildFromBase, type WorktreeCatalogSnapshot } from './worktree-catalog-snapshot-client'
import { WorktreeCatalogReadError } from './worktree-catalog-read-error'
import {
  readWorktreePageCapability,
  pageConnectionStamp,
  worktreePageStart
} from './worktree-page-capability'
import {
  firstPage,
  continuation,
  pagePayload,
  invalid,
  validCatalogRows,
  isPageBridgeRefusal,
  isWorktreePageAnomaly,
  type WorktreePageContinuation
} from './worktree-catalog-page-reply'

import {
  WorktreeCatalogPageBudget,
  WorktreePageConnectionChanged,
  DEADLINE_MS
} from './worktree-catalog-page-budget'
import { readHostedLegacyWorktreeCatalog } from './worktree-catalog-legacy-read'

const PAGE_TIMEOUT_MS = 15_000

type LegacyRead = { kind: 'legacy'; uncertain: boolean }
type PagedRead = { kind: 'paged'; value: WorktreeCatalogSnapshot }
type HostedCatalogReadOptions = {
  freshRetry?: boolean
  scope?: string
  onAttempt?: (connection: string) => void
  onFirstPage?: (rows: Worktree[]) => void
}

class CatalogRefresh {
  readonly budget: WorktreeCatalogPageBudget

  constructor(
    private readonly client: RpcClient,
    private readonly signal: AbortSignal,
    private readonly readOptions: HostedCatalogReadOptions
  ) {
    this.budget = new WorktreeCatalogPageBudget(client, signal)
  }

  private async send(
    connection: string,
    params: Parameters<typeof worktreeCatalogPageRead.request>[1],
    replay: boolean
  ) {
    for (let attempt = 0; ; attempt += 1) {
      this.budget.hop()
      try {
        this.budget.assertCurrent(connection, params)
        const raw = await waitForPromiseWithSignal(
          worktreeCatalogPageRead.request(this.client, params, {
            ...this.budget.options(connection, PAGE_TIMEOUT_MS),
            beforeSend: () => this.budget.assertCurrent(connection, params)
          }),
          this.signal
        )
        const bytes = this.budget.charge(raw)
        this.budget.assertCurrent(connection, params)
        return { raw, bytes }
      } catch (error) {
        if (isPageBridgeRefusal(error)) {
          throw new WorktreeCatalogReadError(
            error.code === 'too-many-pending' ? 'page_busy' : 'page_undeliverable'
          )
        }
        this.budget.assertCurrent(connection, params)
        if (
          !replay ||
          attempt > 0 ||
          this.client.getState() !== 'connected' ||
          isLogicalClientCutoverError(error) ||
          !isRpcDeliveryUnknown(error)
        ) {
          throw isRpcRequestDeadline(error)
            ? new WorktreeCatalogReadError('page_limit_time', true)
            : error
        }
      }
    }
  }

  async read(
    connection: string,
    held: WorktreeCatalogSnapshot | undefined
  ): Promise<LegacyRead | PagedRead> {
    this.budget.assertCurrent(connection)
    const capability = await readWorktreePageCapability(this.client, this.signal)
    this.budget.assertCurrent(connection)
    if (capability.kind !== 'present') {
      return { kind: 'legacy', uncertain: capability.kind === 'unknown' }
    }
    const { runtimeId } = capability
    const scope = this.readOptions.scope ?? 'host-list'
    const base =
      held?.paged?.connection === connection &&
      held.paged.runtimeId === runtimeId &&
      held.paged.scope === scope
        ? held
        : undefined
    const start = await this.send(connection, worktreePageStart(base?.snapshotId ?? null), false)
    if (isWorktreePageAnomaly(start.raw)) {
      if (this.readOptions.freshRetry) {
        capability.invalidate()
      } else {
        const refreshed = await readWorktreePageCapability(
          this.client,
          this.signal,
          performance.now()
        )
        this.budget.assertCurrent(connection)
        if (refreshed.kind !== 'present') {
          return { kind: 'legacy', uncertain: refreshed.kind === 'unknown' }
        }
      }
      if (start.raw.ok) {
        return invalid()
      }
      throw new WorktreeCatalogReadError('page_reply_over_budget')
    }
    const parsed = firstPage.safeParse(pagePayload(start, runtimeId))
    if (!parsed.success) {
      return invalid()
    }
    const first = parsed.data
    if ('unchanged' in first) {
      return base && base.snapshotId === first.snapshotId
        ? { kind: 'paged', value: base }
        : invalid()
    }
    if (
      first.totalCount < first.enumerated ||
      first.truncated !== first.totalCount > first.enumerated
    ) {
      return invalid()
    }
    let worktrees: Worktree[] | null
    if ('worktrees' in first) {
      worktrees = first.worktrees
    } else if ('rowsFromBase' in first) {
      worktrees =
        base?.snapshotId === first.baseSnapshotId
          ? rebuildFromBase(first.rowsFromBase, base.worktrees)
          : null
    } else {
      worktrees = await this.continue(connection, runtimeId, first)
    }
    this.budget.assertCurrent(connection)
    if (!validCatalogRows(worktrees, first.enumerated)) {
      return invalid()
    }
    return {
      kind: 'paged',
      value: {
        snapshotId: first.snapshotId,
        worktrees,
        paged: { connection, runtimeId, scope },
        listing: {
          mode: 'paged',
          enumerated: first.enumerated,
          totalCount: first.totalCount,
          truncated: first.truncated,
          hostScope: first.hostScope,
          coverage: first.coverage
        }
      }
    }
  }

  private async continue(
    connection: string,
    runtimeId: string,
    first: WorktreePageContinuation & { enumerated: number }
  ): Promise<Worktree[]> {
    const worktrees = first.worktreesPage
    const { total, cursor } = first.page
    let offset = first.page.offset
    if (
      first.page.done ||
      offset === 0 ||
      !validCatalogRows(worktrees, offset) ||
      offset >= total ||
      total !== first.enumerated
    ) {
      return invalid()
    }
    this.readOptions.onFirstPage?.([...worktrees])
    while (offset < total) {
      const answer = await this.send(connection, { page: { cursor, offset } }, true)
      const parsed = continuation.safeParse(pagePayload(answer, runtimeId))
      if (!parsed.success) {
        return invalid()
      }
      const value = parsed.data
      const next = value.page
      if (
        value.snapshotId !== first.snapshotId ||
        next.total !== total ||
        next.cursor !== cursor ||
        next.offset !== offset + value.worktreesPage.length ||
        next.offset <= offset ||
        next.offset > total ||
        next.done !== (next.offset === total)
      ) {
        return invalid()
      }
      for (const row of value.worktreesPage) {
        worktrees.push(row)
      }
      offset = next.offset
    }
    return worktrees
  }
}

export async function readHostedWorktreeCatalogSnapshot(
  client: RpcClient,
  held: WorktreeCatalogSnapshot | undefined,
  signal?: AbortSignal,
  options: HostedCatalogReadOptions = {}
): Promise<WorktreeCatalogSnapshot> {
  if (options.freshRetry) {
    held = undefined
  }
  const controller = new AbortController()
  const cancel = () => controller.abort(signal?.reason)
  signal?.addEventListener('abort', cancel, { once: true })
  if (signal?.aborted) {
    cancel()
  }
  const timeout = setTimeout(
    () => controller.abort(new WorktreeCatalogReadError('page_limit_time')),
    DEADLINE_MS
  )
  const refresh = new CatalogRefresh(client, controller.signal, options)
  try {
    for (let attempt = 0; ; attempt += 1) {
      const connection = pageConnectionStamp(client)
      options.onAttempt?.(connection)
      let result: PagedRead | LegacyRead
      try {
        result = await refresh.read(connection, held)
      } catch (error) {
        const restart =
          error instanceof WorktreePageConnectionChanged ||
          isLogicalClientCutoverError(error) ||
          (error instanceof WorktreeCatalogReadError &&
            (error.code === 'invalid_response' ||
              error.code === 'page_cursor_expired' ||
              error.code === 'page_cursor_mismatch'))
        if (
          options.freshRetry ||
          attempt > 0 ||
          !restart ||
          controller.signal.aborted ||
          client.getState() !== 'connected'
        ) {
          throw error
        }
        held = undefined
        continue
      }
      if (result.kind === 'paged') {
        return result.value
      }
      return await readHostedLegacyWorktreeCatalog({
        client,
        connection,
        held,
        budget: refresh.budget,
        signal: controller.signal,
        uncertain: result.uncertain,
        scope: options.scope ?? 'host-list',
        onFirstPage: options.onFirstPage
      })
    }
  } finally {
    clearTimeout(timeout)
    controller.abort()
    signal?.removeEventListener('abort', cancel)
  }
}
