import type {
  GitHubPRRefreshCandidate,
  PRRefreshOutcome
} from '../../../shared/github/pull-requests/refresh/pull-request-refresh-types'
import { schedulePRWatchRead } from '../pull-requests/refresh/pr-refresh-coordinator'
import {
  prWatchPlanDueAt,
  prWatchReadPlan,
  prWatchSettled
} from '../pull-requests/refresh/pr-refresh-watch-jobs'
import { fetchPRReviewObservations } from './pr-review-observations'
import { orderPRWatchOutcome } from './pr-watch-outcome-order'
import { parsePRKey, prWatchCandidate, type PRWatchServiceDeps } from './pr-watch-types'
import { isPRWatchWorkspaceWslStopped } from './pr-watch-workspace-wsl-gate'

const REVIEW_INTERVAL_MS = 120_000
const FINAL_RETRY_DELAYS_MS: readonly number[] = [120_000, 300_000, 600_000]

export type ChatWatch = {
  candidate: GitHubPRRefreshCandidate
  lastActionAt: number
  lastReviewReadAt?: number
  finalReviewRetry?: { attempts: number; dueAt: number }
}

type Found = Extract<PRRefreshOutcome, { kind: 'found' }>
type ScanDeps = Pick<PRWatchServiceDeps, 'database' | 'logger' | 'chatWorkspace'>
type Scan = { watch: ChatWatch; settled: boolean }

export class PRBotReviewScan {
  private readonly scans = new Map<string, Promise<unknown>>()
  private readonly newest = new Map<string, Scan>()

  constructor(
    private readonly deps: ScanDeps,
    private readonly host: {
      now: () => number
      current: (key: string) => ChatWatch | undefined
      active: (watch: ChatWatch) => boolean
      finish: (key: string, work: () => Promise<void>) => Promise<void>
      end: (key: string, watch: ChatWatch) => Promise<void>
      owe: (chatId: string) => void
    }
  ) {}

  accept(prKey: string, watch: ChatWatch, outcome: Found): Promise<void> | undefined {
    const settled = prWatchSettled(outcome.pr)
    const existing = this.newest.get(prKey)
    if (!settled) {
      watch.finalReviewRetry = undefined
      const plan = prWatchReadPlan(outcome)
      const dueAt = plan && prWatchPlanDueAt(plan)
      if (plan && dueAt !== null) {
        schedulePRWatchRead({ prKey }, watch.candidate, dueAt, {
          defer: !existing?.settled,
          plan
        })
      }
    }
    if (existing?.watch === watch && existing.settled === settled) {
      return
    }
    const retry = watch.finalReviewRetry
    if (settled && retry && this.host.now() < retry.dueAt) {
      schedulePRWatchRead({ prKey }, watch.candidate, retry.dueAt)
      return
    }
    const scan = { watch, settled }
    this.newest.set(prKey, scan)
    const isLatest = () => this.newest.get(prKey) === scan
    return orderPRWatchOutcome(this.scans, prKey, async () => {
      try {
        if (!isLatest() || this.host.current(prKey) !== watch) {
          return
        }
        const complete = !this.host.active(watch) || (await this.read(prKey, watch, settled))
        if (settled) {
          await this.host.finish(prKey, async () => {
            if (!isLatest() || this.host.current(prKey) !== watch) {
              return
            }
            const attempts = retry?.attempts ?? 0
            const delay = FINAL_RETRY_DELAYS_MS[attempts]
            if (complete || !this.host.active(watch) || delay === undefined) {
              await this.host.end(prKey, watch)
              return
            }
            const dueAt = this.host.now() + delay
            watch.finalReviewRetry = { attempts: attempts + 1, dueAt }
            schedulePRWatchRead({ prKey }, watch.candidate, dueAt)
          })
        }
      } finally {
        if (isLatest()) {
          this.newest.delete(prKey)
        }
      }
    }).catch((error: unknown) => this.failed(prKey, error))
  }

  private async read(prKey: string, watch: ChatWatch, settled: boolean): Promise<boolean> {
    const pr = parsePRKey(prKey)
    const now = this.host.now()
    if (
      !pr ||
      (!settled &&
        watch.lastReviewReadAt !== undefined &&
        now - watch.lastReviewReadAt < REVIEW_INTERVAL_MS)
    ) {
      return true
    }
    watch.lastReviewReadAt = now
    const { database, chatWorkspace } = this.deps
    try {
      let complete = true
      const scopes = new Map<string, { candidate: GitHubPRRefreshCandidate; chatIds: string[] }>()
      for (const chatId of await database.read({ kind: 'review-owners', prKey })) {
        const workspace = await chatWorkspace(chatId)
        if (workspace === 'not-git' || workspace?.connectionId) {
          continue
        }
        if (!workspace || (await isPRWatchWorkspaceWslStopped(workspace))) {
          complete = false
          continue
        }
        const key = JSON.stringify([workspace.repoPath, workspace.wslDistro ?? null])
        const scope = scopes.get(key) ?? {
          candidate: prWatchCandidate(workspace, pr.number),
          chatIds: []
        }
        scope.chatIds.push(chatId)
        scopes.set(key, scope)
      }
      const results = await Promise.allSettled(
        Array.from(scopes.values(), ({ candidate, chatIds }) =>
          fetchPRReviewObservations(candidate, pr, async (posts) => {
            const active = this.host.current(prKey)
            if (posts.length && active && this.host.active(active)) {
              for (const chatId of await database.write({
                kind: 'review-posts',
                prKey,
                posts,
                chatIds
              })) {
                this.host.owe(chatId)
              }
            }
          })
        )
      )
      for (const result of results) {
        if (result.status === 'rejected') {
          this.failed(prKey, result.reason)
          complete = false
        }
      }
      return complete
    } catch (error) {
      this.failed(prKey, error)
      return false
    }
  }

  private failed(prKey: string, error: unknown): void {
    this.deps.logger.warn('reading PR review posts failed', { scope: 'pr-watch', prKey, error })
  }
}
