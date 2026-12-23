import { getObservedAccountUsage } from '../../../../../shared/agent-usage/rate-limits/account-usage-observations'
import type { RateLimitWindow } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { AgentSessionConversationView } from '../../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type { RateLimitService } from '../../../../rate-limits/service/rate-limit-service'
import {
  readAgentSessionRecordStore,
  resolveLineageRunningSession
} from '../../addressing/session-lineage/structured-session-lineage'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { DispatchContextRow } from '../../db/orchestration-records'
import { structuredWorkerIdentities } from '../../terminal-authority/structured-sessions/structured-worker-identity'
import { observedWorkerTokens } from '../launch/worker-runtime'
import { dispatchReportMailbox } from './dispatch-report-mailbox'

function remaining(window: RateLimitWindow | null | undefined, now: number) {
  if (!window) {
    return undefined
  }
  const { usedPercent, windowMinutes, resetsAt } = window
  if (
    !Number.isFinite(usedPercent) ||
    usedPercent < 0 ||
    !Number.isSafeInteger(windowMinutes) ||
    windowMinutes <= 0 ||
    (resetsAt !== null && (!Number.isSafeInteger(resetsAt) || resetsAt <= now))
  ) {
    return undefined
  }
  return { windowMinutes, remainingPercent: Math.max(0, 100 - usedPercent), resetsAt }
}

/** Match the live launch slot, even if the user has selected another account since dispatch. */
export function workerAccountQuota(
  record: Pick<
    AgentSessionConversationView,
    'provider' | 'location' | 'launchedAccount' | 'currentFence'
  >,
  limits: Pick<RateLimitService, 'cachedAccountUsage'>,
  now: number
) {
  const { provider, launchedAccount: launch, location } = record
  if (
    (provider !== 'claude' && provider !== 'codex') ||
    !launch ||
    launch.fence !== record.currentFence ||
    (launch.route !== 'system' && launch.route !== 'managed') ||
    (launch.route === 'managed' && !launch.accountId) ||
    (launch.route === 'system' && launch.accountId !== undefined)
  ) {
    return undefined
  }
  const reading = getObservedAccountUsage(limits.cachedAccountUsage(provider), {
    accountId: launch.accountId ?? null,
    runtime: location.wslDistro === null ? 'host' : 'wsl',
    wslDistro: location.wslDistro
  })
  if (
    !reading ||
    reading.provider !== provider ||
    reading.status !== 'ok' ||
    !Number.isSafeInteger(reading.updatedAt) ||
    reading.updatedAt <= 0 ||
    reading.updatedAt > now
  ) {
    return undefined
  }
  const session = remaining(reading.session, now)
  const weekly = remaining(reading.weekly, now)
  const monthly = remaining(reading.monthly, now)
  return session || weekly || monthly
    ? { observedAt: reading.updatedAt, session, weekly, monthly }
    : undefined
}

export function workerReportUsage(
  db: OrchestrationDb,
  dispatch: DispatchContextRow,
  to: string,
  getLimits: () => Pick<RateLimitService, 'cachedAccountUsage'> | null
) {
  const identity =
    dispatch.assignee_handle && structuredWorkerIdentities.get(dispatch.assignee_handle)
  if (!identity || identity.paneKey !== dispatch.assignee_pane_key) {
    return undefined
  }
  try {
    if (to !== dispatchReportMailbox(db, dispatch) || db.getPeerRun(dispatch.run_id)) {
      return undefined
    }
  } catch {
    return undefined
  }
  const tokens = observedWorkerTokens(db, identity, dispatch.id)
  let accountQuota: ReturnType<typeof workerAccountQuota>
  try {
    const session = resolveLineageRunningSession(readAgentSessionRecordStore(), identity.sessionId)
    if (session.kind === 'here') {
      const limits = getLimits()
      if (limits) {
        accountQuota = workerAccountQuota(session.record, limits, Date.now())
      }
    }
  } catch {
    // A missing usage service must never block completion.
  }
  return tokens || accountQuota ? { tokens, accountQuota } : undefined
}

export type WorkerUsage = NonNullable<ReturnType<typeof workerReportUsage>>
