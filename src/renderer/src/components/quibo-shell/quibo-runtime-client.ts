import type { QuiboEditTicketArgs } from '../../../../shared/rpc-contract/quibo/control-room-params'
import { z } from 'zod'
import {
  QuiboActionResultSchema,
  QuiboEvalsReportSchema,
  QuiboFailureReportSchema,
  QuiboMachineHealthSchema,
  QuiboOrgDirectorySchema,
  QuiboOrgSnapshotSchema,
  QuiboOrgSummarySchema,
  QuiboUsageReportSchema
} from '../../../../shared/quibo/control-room-schemas'
import {
  QuiboCloudSessionSchema,
  type QuiboCloudSession
} from '../../../../shared/quibo/cloud-session'
import {
  QuiboGithubRepositoriesSchema,
  type QuiboGithubRepositories
} from '../../../../shared/quibo/github-repositories'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  QuiboActionResult,
  QuiboEvalsReport,
  QuiboFailureReport,
  QuiboMachineHealth,
  QuiboOrgDirectory,
  QuiboOrgSnapshot,
  QuiboOrgSummary,
  QuiboUsageReport
} from '../../../../shared/quibo/control-room-types'
import { displayMachineHealth } from '@/lib/smoke-display'
import { hasRuntimeRpcErrorCode } from '../../../../shared/remote-runtime/rpc/runtime-rpc-error-code'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { callRuntimeRpc } from '../../runtime/rpc/calls/runtime-rpc-call'
import type { QuiboComputerAutomation } from './quibo-shell-types'

const READ_TIMEOUT = { timeoutMs: 12_000, background: true }
const WRITE_TIMEOUT = { timeoutMs: 15_000 }

const ManagedAccountsSchema = lazyZodSchema(() =>
  z
    .object({
      accounts: z.array(z.object({ id: z.string(), email: z.string() })),
      activeAccountId: z.string().nullable(),
      systemDefaultEmail: z.string().optional(),
      systemDefault: z.object({ email: z.string().nullable() }).optional().catch(undefined)
    })
    .nullish()
    .catch(null)
)
const ActiveAccountsReplySchema = lazyZodSchema(() =>
  z.object({ claude: ManagedAccountsSchema, codex: ManagedAccountsSchema })
)

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

export async function listQuiboOrgsRpc(target: RuntimeClientTarget): Promise<QuiboOrgSummary[]> {
  return z
    .array(QuiboOrgSummarySchema)
    .parse(await callRuntimeRpc<unknown>(target, 'quibo.listOrgs', undefined, READ_TIMEOUT))
}

export async function listQuiboCloudSessionsRpc(
  target: RuntimeClientTarget
): Promise<QuiboCloudSession[]> {
  return z
    .array(QuiboCloudSessionSchema)
    .parse(
      await callRuntimeRpc<unknown>(target, 'quibo.listCloudSessions', undefined, READ_TIMEOUT)
    )
}

export async function getQuiboOrgSnapshotRpc(
  target: RuntimeClientTarget,
  orgName: string
): Promise<QuiboOrgSnapshot> {
  return QuiboOrgSnapshotSchema.parse(
    await callRuntimeRpc<unknown>(target, 'quibo.getOrgSnapshot', { orgName }, READ_TIMEOUT)
  )
}

export type QuiboPeriodArgs = { orgName: string; from?: string }
export type QuiboNoReport = Exclude<QuiboUsageReport, { status: 'ready' }>

async function readPeriodReport<T>(
  target: RuntimeClientTarget,
  method: 'quibo.getUsage' | 'quibo.getEvals',
  schema: z.ZodType<T>,
  args: QuiboPeriodArgs
): Promise<T | QuiboNoReport> {
  try {
    return schema.parse(await callRuntimeRpc<unknown>(target, method, args, READ_TIMEOUT))
  } catch (error) {
    if (hasRuntimeRpcErrorCode(error, 'method_not_found')) {
      return { status: 'needs-update', part: 'computer' }
    }
    throw error
  }
}

export const getQuiboUsageRpc = (
  target: RuntimeClientTarget,
  args: QuiboPeriodArgs
): Promise<QuiboUsageReport> =>
  readPeriodReport(target, 'quibo.getUsage', QuiboUsageReportSchema, args)

export const getQuiboEvalsRpc = (
  target: RuntimeClientTarget,
  args: QuiboPeriodArgs
): Promise<QuiboEvalsReport> =>
  readPeriodReport(target, 'quibo.getEvals', QuiboEvalsReportSchema, args)

export async function getQuiboRepeatedFailuresRpc(
  target: RuntimeClientTarget,
  orgName: string
): Promise<QuiboFailureReport> {
  try {
    return QuiboFailureReportSchema.parse(
      await callRuntimeRpc<unknown>(target, 'quibo.getRepeatedFailures', { orgName }, READ_TIMEOUT)
    )
  } catch (error) {
    if (hasRuntimeRpcErrorCode(error, 'method_not_found')) {
      return { status: 'needs-update', part: 'computer' }
    }
    throw error
  }
}

export async function getQuiboOrgDirectoryRpc(
  target: RuntimeClientTarget,
  orgName: string
): Promise<QuiboOrgDirectory> {
  try {
    return QuiboOrgDirectorySchema.parse(
      await callRuntimeRpc<unknown>(target, 'quibo.getOrgDirectory', { orgName }, READ_TIMEOUT)
    )
  } catch (error) {
    if (hasRuntimeRpcErrorCode(error, 'method_not_found')) {
      return { status: 'needs-update' }
    }
    throw error
  }
}

export async function listQuiboGithubRepositoriesRpc(
  target: RuntimeClientTarget
): Promise<QuiboGithubRepositories> {
  try {
    return QuiboGithubRepositoriesSchema.parse(
      await callRuntimeRpc<unknown>(target, 'quibo.listGithubRepositories', undefined, READ_TIMEOUT)
    )
  } catch (error) {
    return {
      status: hasRuntimeRpcErrorCode(error, 'method_not_found') ? 'needs-update' : 'unavailable'
    }
  }
}

export async function decideQuiboApprovalRpc(
  target: RuntimeClientTarget,
  args: { orgName: string; approvalId: string; decision: 'approved' | 'rejected'; note?: string }
): Promise<QuiboActionResult> {
  return QuiboActionResultSchema.parse(
    await callRuntimeRpc<unknown>(target, 'quibo.decideApproval', args, WRITE_TIMEOUT)
  )
}

export async function launchQuiboTicketRpc(
  target: RuntimeClientTarget,
  args: { orgName: string; ticketId: string }
): Promise<QuiboActionResult> {
  return QuiboActionResultSchema.parse(
    await callRuntimeRpc<unknown>(target, 'quibo.launchTicket', args, WRITE_TIMEOUT)
  )
}

/** Null when the computer's Quibo is too old to take an answer. */
export async function answerQuiboTicketRpc(
  target: RuntimeClientTarget,
  args: { orgName: string; ticketId: string; text: string }
): Promise<QuiboActionResult | null> {
  try {
    return QuiboActionResultSchema.parse(
      await callRuntimeRpc<unknown>(target, 'quibo.answerTicket', args, WRITE_TIMEOUT)
    )
  } catch (error) {
    if (hasRuntimeRpcErrorCode(error, 'method_not_found')) {
      return null
    }
    throw error
  }
}

/** Null when the computer's Quibo is too old to cancel. */
export async function cancelQuiboTicketRpc(
  target: RuntimeClientTarget,
  args: { orgName: string; ticketId: string }
): Promise<QuiboActionResult | null> {
  try {
    return QuiboActionResultSchema.parse(
      await callRuntimeRpc<unknown>(target, 'quibo.cancelTicket', args, WRITE_TIMEOUT)
    )
  } catch (error) {
    if (hasRuntimeRpcErrorCode(error, 'method_not_found')) {
      return null
    }
    throw error
  }
}

/** Null when the computer's Quibo is too old to edit. */
export async function editQuiboTicketRpc(
  target: RuntimeClientTarget,
  args: QuiboEditTicketArgs
): Promise<QuiboActionResult | null> {
  try {
    return QuiboActionResultSchema.parse(
      await callRuntimeRpc<unknown>(target, 'quibo.editTicket', args, WRITE_TIMEOUT)
    )
  } catch (error) {
    if (hasRuntimeRpcErrorCode(error, 'method_not_found')) {
      return null
    }
    throw error
  }
}

export async function startQuiboEvaluationRpc(
  target: RuntimeClientTarget,
  args: { orgName: string; ticketId: string }
): Promise<QuiboActionResult> {
  return QuiboActionResultSchema.parse(
    await callRuntimeRpc<unknown>(target, 'quibo.startEvaluation', args, WRITE_TIMEOUT)
  )
}

export async function getQuiboMachineHealthRpc(
  target: RuntimeClientTarget
): Promise<QuiboMachineHealth> {
  return displayMachineHealth(
    QuiboMachineHealthSchema.parse(
      await callRuntimeRpc<unknown>(target, 'quibo.getMachineHealth', undefined, READ_TIMEOUT)
    )
  )
}

/** Every automation of the computer; throws when they cannot be read, which is not "none". */
export async function listQuiboAutomationsRpc(
  target: RuntimeClientTarget
): Promise<QuiboComputerAutomation[]> {
  const raw = await callRuntimeRpc<unknown>(target, 'automation.list', {}, READ_TIMEOUT)
  const reply: unknown = isRecord(raw) && !Array.isArray(raw) ? raw.automations : raw
  if (!Array.isArray(reply)) {
    throw new Error('The computer did not send a list of automations.')
  }
  return reply.filter(isRecord).map((item) => {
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
    const runContext = isRecord(item.runContext) ? item.runContext : null
    return {
      id: String(item.id ?? item.name ?? Math.random()),
      name: String(item.name ?? item.title ?? 'Automation'),
      subtitle: schedule,
      active: enabled,
      repoId: String(runContext?.repoId ?? item.projectId ?? '') || null
    }
  })
}

export type QuiboActiveAccounts = { claude: string | null; codex: string | null }

/** The accounts new agents on a computer start with. Null is unknown. */
export async function getQuiboActiveAccountsRpc(
  target: RuntimeClientTarget
): Promise<QuiboActiveAccounts> {
  const reply = ActiveAccountsReplySchema.parse(
    await callRuntimeRpc<unknown>(target, 'accounts.list', { refreshUsage: false }, READ_TIMEOUT)
  )
  const activeEmail = (state: (typeof reply)['claude']): string | null =>
    (state?.activeAccountId
      ? state.accounts.find(({ id }) => id === state.activeAccountId)?.email
      : (state?.systemDefaultEmail ?? state?.systemDefault?.email)) ?? null
  return { claude: activeEmail(reply.claude), codex: activeEmail(reply.codex) }
}
