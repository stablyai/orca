import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  QuiboActionResult,
  QuiboMachineHealth,
  QuiboOrgSnapshot,
  QuiboOrgSummary
} from '../../../../shared/quibo/control-room-types'
import { callRuntimeRpc } from '../../runtime/rpc/calls/runtime-rpc-call'
import type { QuiboAutomationSummary, QuiboClaudeLimits } from './quibo-shell-types'

const READ_TIMEOUT = { timeoutMs: 12_000, background: true }
const WRITE_TIMEOUT = { timeoutMs: 15_000 }

export function listQuiboOrgsRpc(target: RuntimeClientTarget): Promise<QuiboOrgSummary[]> {
  return callRuntimeRpc<QuiboOrgSummary[]>(target, 'quibo.listOrgs', undefined, READ_TIMEOUT)
}

export function getQuiboOrgSnapshotRpc(
  target: RuntimeClientTarget,
  orgName: string
): Promise<QuiboOrgSnapshot> {
  return callRuntimeRpc<QuiboOrgSnapshot>(target, 'quibo.getOrgSnapshot', { orgName }, READ_TIMEOUT)
}

export function decideQuiboApprovalRpc(
  target: RuntimeClientTarget,
  args: { orgName: string; approvalId: string; decision: 'approved' | 'rejected'; note?: string }
): Promise<QuiboActionResult> {
  return callRuntimeRpc<QuiboActionResult>(target, 'quibo.decideApproval', args, WRITE_TIMEOUT)
}

export function launchQuiboTicketRpc(
  target: RuntimeClientTarget,
  args: { orgName: string; ticketId: string }
): Promise<QuiboActionResult> {
  return callRuntimeRpc<QuiboActionResult>(target, 'quibo.launchTicket', args, WRITE_TIMEOUT)
}

export function getQuiboMachineHealthRpc(target: RuntimeClientTarget): Promise<QuiboMachineHealth> {
  return callRuntimeRpc<QuiboMachineHealth>(
    target,
    'quibo.getMachineHealth',
    undefined,
    READ_TIMEOUT
  )
}

export async function listQuiboAutomationsRpc(
  target: RuntimeClientTarget
): Promise<QuiboAutomationSummary[]> {
  try {
    const raw = await callRuntimeRpc<unknown>(target, 'automation.list', {}, READ_TIMEOUT)
    const list = Array.isArray(raw)
      ? raw
      : raw &&
          typeof raw === 'object' &&
          Array.isArray((raw as { automations?: unknown }).automations)
        ? (raw as { automations: unknown[] }).automations
        : []
    return list
      .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
      .slice(0, 6)
      .map((item) => {
        const status = String(item.status ?? item.state ?? '')
        const enabled = item.enabled !== false && status !== 'paused' && status !== 'disabled'
        const schedule =
          typeof item.scheduleLabel === 'string'
            ? item.scheduleLabel
            : typeof item.triggerSummary === 'string'
              ? item.triggerSummary
              : enabled
                ? 'Active automation'
                : 'Paused'
        return {
          id: String(item.id ?? item.name ?? Math.random()),
          name: String(item.name ?? item.title ?? 'Automation'),
          subtitle: schedule,
          active: enabled
        }
      })
  } catch {
    return []
  }
}

function formatResetWindow(resetsAt: unknown): string | null {
  if (typeof resetsAt !== 'string' || !resetsAt) {
    return null
  }
  const ms = Date.parse(resetsAt) - Date.now()
  if (!Number.isFinite(ms) || ms <= 0) {
    return null
  }
  const mins = Math.round(ms / 60_000)
  if (mins < 60) {
    return `resets in ${mins}m`
  }
  const hrs = Math.floor(mins / 60)
  const rem = mins % 60
  if (hrs < 24) {
    return `resets in ${hrs}h ${rem}m`
  }
  const date = new Date(resetsAt)
  return `resets ${date.toLocaleDateString(undefined, { weekday: 'short' })}`
}

export async function getQuiboClaudeLimitsRpc(
  target: RuntimeClientTarget
): Promise<QuiboClaudeLimits> {
  try {
    const snapshot = await callRuntimeRpc<Record<string, unknown>>(
      target,
      'accounts.list',
      { refreshUsage: false },
      READ_TIMEOUT
    )
    const rateLimits = snapshot?.rateLimits as Record<string, unknown> | undefined
    const claude = rateLimits?.claude as Record<string, unknown> | undefined
    const session = claude?.session as { utilization?: number; resetsAt?: string } | undefined
    const weekly = claude?.weekly as { utilization?: number; resetsAt?: string } | undefined
    return {
      fiveHourPercent:
        typeof session?.utilization === 'number' ? Math.round(session.utilization) : null,
      fiveHourReset: formatResetWindow(session?.resetsAt),
      weeklyPercent:
        typeof weekly?.utilization === 'number' ? Math.round(weekly.utilization) : null,
      weeklyReset: formatResetWindow(weekly?.resetsAt)
    }
  } catch {
    return {
      fiveHourPercent: null,
      fiveHourReset: null,
      weeklyPercent: null,
      weeklyReset: null
    }
  }
}
