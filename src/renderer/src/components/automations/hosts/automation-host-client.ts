import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { getRuntimeEnvironmentStatus } from '@/runtime/rpc/compatibility/runtime-compatibility-probe'
import { translate } from '@/i18n/i18n'
import { getPairedWebClientEnvironmentId } from '@/app-shell/platform/paired-web-client-host'
import { botTarget, type BotOnHost } from '@/lib/bot-hosts'
import type { BotReadAuthority } from '@/components/bots/bot-read-authority'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { AUTOMATION_BOT_PERMISSION_MODE_RUNTIME_CAPABILITY } from '../../../../../shared/automations/automation-runtime-capabilities'
import {
  AutomationHostScopeUnsupportedError,
  prepareAutomationLaunchSetup
} from './automation-capability-probe'
import type {
  Automation,
  AutomationCreateInput,
  AutomationUpdateInput
} from '../../../../../shared/automations/automation-definition'
import { canonicalAutomationSchedule } from '../../../../../shared/automations/scheduling/automation-schedule-canonical-form'
import type { AutomationRun } from '../../../../../shared/automations/history/automation-run'
import type { StableAutomationAuthorityRef } from '../../../../../shared/automations/ownership/automation-owner-ref'
import { parseExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'

export type AutomationWriteOptions = {
  /** Require `automations.bot-permission-mode.v1` on the verified runtime instance before sending the write RPC. */
  requireBotPermissionMode?: boolean
}

/** Rejects writes when the last verified runtime status lacks bot-permission-mode support. */
export function botPermissionParamsForStatus<TParams>(
  params: TParams,
  options?: AutomationWriteOptions
): { paramsForStatus: (status: RuntimeStatus | null) => TParams } | Record<string, never> {
  if (!options?.requireBotPermissionMode) {
    return {}
  }
  return {
    paramsForStatus: (status) => {
      if (
        status?.capabilities?.includes(AUTOMATION_BOT_PERMISSION_MODE_RUNTIME_CAPABILITY) !== true
      ) {
        throw new AutomationHostScopeUnsupportedError(
          translate(
            'automations.botTarget.permissionHostUpdateRequired',
            'Saving an independent permission override requires a newer Orca server. Update the host and try again.'
          )
        )
      }
      return params
    }
  }
}

type RuntimeAutomationCreateInput = Omit<
  AutomationCreateInput,
  'projectId' | 'workspaceId' | 'timezone'
> & {
  repo?: string
  workspace?: string
  timezone?: string
}

type RuntimeAutomationUpdateInput = Omit<AutomationUpdateInput, 'projectId' | 'workspaceId'> & {
  repo?: string
  workspace?: string
}

export type AutomationHostTarget =
  | { kind: 'local' }
  | { kind: 'environment'; environmentId: string }

export function getAutomationHostTargetKey(target: AutomationHostTarget): string {
  return target.kind === 'environment' ? `environment:${target.environmentId}` : 'local'
}

export function getAutomationHostTargetFromKey(key: string | null): AutomationHostTarget | null {
  if (!key) {
    return null
  }
  if (key.startsWith('environment:')) {
    return {
      kind: 'environment',
      environmentId: key.slice('environment:'.length)
    }
  }
  return { kind: 'local' }
}

export function getAutomationTargetFromHostId(
  hostId: string | null | undefined
): AutomationHostTarget {
  const parsed = parseExecutionHostId(hostId)
  return parsed?.kind === 'runtime'
    ? { kind: 'environment', environmentId: parsed.environmentId }
    : { kind: 'local' }
}

/** Map paired web local/SSH hosts to the server runtime authority that the catalog lists. */
export function getAutomationListedTargetFromHostId(
  hostId: string | null | undefined,
  state: { runtimeEnvironments?: readonly { id: string }[] }
): AutomationHostTarget {
  const target = getAutomationTargetFromHostId(hostId)
  const environmentId = target.kind === 'local' ? getPairedWebClientEnvironmentId(state) : null
  return environmentId ? { kind: 'environment', environmentId } : target
}

export function getAutomationAuthorityTarget(
  authority: StableAutomationAuthorityRef
): AutomationHostTarget {
  return authority.kind === 'runtime'
    ? { kind: 'environment', environmentId: authority.environmentId }
    : { kind: 'local' }
}

export function getAutomationListTarget(
  settings: Pick<GlobalSettings, 'activeRuntimeEnvironmentId'> | null | undefined
): AutomationHostTarget {
  const environmentId = settings?.activeRuntimeEnvironmentId?.trim()
  return environmentId ? { kind: 'environment', environmentId } : { kind: 'local' }
}

export function getAutomationOwnerTarget(
  automation: Pick<Automation, 'runContext'>,
  sourceTarget?: AutomationHostTarget | null
): AutomationHostTarget {
  if (sourceTarget?.kind === 'environment') {
    return sourceTarget
  }
  return getAutomationTargetFromHostId(automation.runContext?.hostId)
}

/** Renames the desktop input's target fields to the wire contract every authority speaks. */
export function toRuntimeAutomationCreateInput(
  input: AutomationCreateInput
): RuntimeAutomationCreateInput {
  const { projectId, workspaceId, ...fields } = input
  // Why: an older host's parser matches only uppercase keywords, so send the form the host stores.
  const rest = { ...fields, rrule: canonicalAutomationSchedule(fields.rrule) }
  // A bot automation's folder comes from its bot, so it names no project or workspace.
  if (input.bot) {
    return rest
  }
  return {
    ...rest,
    // Machine selectors must not fall back to path/name matching on a remote host.
    repo: `id:${projectId}`,
    workspace: input.workspaceMode === 'existing' && workspaceId ? `id:${workspaceId}` : undefined
  }
}
/** Renames the desktop input's target fields to the wire contract every authority speaks. */
export function toRuntimeAutomationUpdateInput(
  input: AutomationUpdateInput
): RuntimeAutomationUpdateInput {
  const { projectId, workspaceId, ...rest } = input
  return {
    ...rest,
    ...(rest.rrule !== undefined ? { rrule: canonicalAutomationSchedule(rest.rrule) } : {}),
    ...(projectId !== undefined ? { repo: `id:${projectId}` } : {}),
    ...(workspaceId !== undefined
      ? { workspace: workspaceId ? `id:${workspaceId}` : undefined }
      : {})
  }
}

export async function listAutomationsForTarget(
  target: AutomationHostTarget
): Promise<Automation[]> {
  const result = await callRuntimeRpc<{ automations: Automation[] }>(
    target,
    'automation.list',
    undefined,
    { timeoutMs: 15_000 }
  )
  return result.automations
}

/** Fetch one automation’s history; list usage comes from authority projections so page cost cannot scale with all retained runs. */
export async function listAutomationRunsForTarget(
  target: AutomationHostTarget,
  automationId: string,
  expectedEnvironmentPairingRevision?: number
): Promise<AutomationRun[]> {
  const result = await callRuntimeRpc<{ runs: AutomationRun[] }>(
    target,
    'automation.runs',
    { automationId },
    { timeoutMs: 15_000, expectedEnvironmentPairingRevision }
  )
  return result.runs
}

export async function showAutomationForTarget(
  target: AutomationHostTarget,
  automationId: string
): Promise<Automation> {
  const result = await callRuntimeRpc<{ automation: Automation }>(
    target,
    'automation.show',
    { id: automationId },
    { timeoutMs: 15_000 }
  )
  return result.automation
}

/** Its host's message for an id it does not have. */
export function isAutomationNotFoundError(error: unknown): boolean {
  return error instanceof Error && error.message.startsWith('Automation not found')
}

/** The newest few runs; a host without paging sends them all, newest first. */
export async function listRecentAutomationRunsForTarget(
  target: AutomationHostTarget,
  automationId: string,
  limit: number
): Promise<AutomationRun[]> {
  const result = await callRuntimeRpc<{ runs: AutomationRun[] }>(
    target,
    'automation.runs',
    { automationId, limit },
    { timeoutMs: 15_000 }
  )
  return result.runs.slice(0, limit)
}

export async function updateAutomationForTarget(
  automation: Pick<Automation, 'id' | 'runContext'>,
  updates: AutomationUpdateInput,
  sourceTarget?: AutomationHostTarget | null,
  options?: AutomationWriteOptions
): Promise<Automation> {
  const target = getAutomationOwnerTarget(automation, sourceTarget)
  const prepared = await prepareAutomationLaunchSetup(
    target.kind === 'environment'
      ? {
          kind: 'runtime',
          environmentId: target.environmentId,
          pairingRevision: 0
        }
      : { kind: 'desktop' },
    updates
  )
  const params = { id: automation.id, updates: toRuntimeAutomationUpdateInput(prepared) }
  const permissionGuard =
    target.kind === 'environment' ? botPermissionParamsForStatus(params, options) : {}
  let expectedEnvironmentRuntimeId: string | undefined
  if (target.kind === 'environment' && options?.requireBotPermissionMode) {
    // Uncaptured fallback writes must probe fresh host capabilities instead of reusing cached success.
    const freshStatus = await getRuntimeEnvironmentStatus(target.environmentId, 15_000)
    if ('paramsForStatus' in permissionGuard) {
      permissionGuard.paramsForStatus(freshStatus)
    }
    expectedEnvironmentRuntimeId = freshStatus.runtimeId
  }
  const result = await callRuntimeRpc<{ automation: Automation }>(
    target,
    'automation.update',
    params,
    {
      timeoutMs: 15_000,
      ...permissionGuard,
      ...(expectedEnvironmentRuntimeId !== undefined ? { expectedEnvironmentRuntimeId } : {})
    }
  )
  return result.automation
}

export async function deleteAutomationForTarget(
  automation: Pick<Automation, 'id' | 'runContext'>,
  sourceTarget?: AutomationHostTarget | null
): Promise<void> {
  const target = getAutomationOwnerTarget(automation, sourceTarget)
  await callRuntimeRpc(target, 'automation.delete', { id: automation.id }, { timeoutMs: 15_000 })
}

/** Where a bot automation's delete may go: only the incarnation that listed it, never a recapture. */
export function botAutomationDeleteRoute(
  authority: BotReadAuthority,
  target: RuntimeClientTarget
): { target: AutomationHostTarget; expectedEnvironmentPairingRevision?: number } | null {
  if (authority.kind === 'local') {
    return target.kind === 'local' ? { target: { kind: 'local' } } : null
  }
  return authority.kind === 'environment' &&
    target.kind === 'environment' &&
    target.environmentId === authority.environmentId
    ? {
        target: { kind: 'environment', environmentId: authority.environmentId },
        expectedEnvironmentPairingRevision: authority.pairingRevision
      }
    : null
}

/** Deletes a bot's automation on the host incarnation whose read listed it. */
export async function deleteBotAutomation(
  bot: BotOnHost,
  automationId: string,
  authority: BotReadAuthority
): Promise<void> {
  const route = botAutomationDeleteRoute(authority, botTarget(bot))
  if (!route) {
    throw new Error('The host that listed the automation is unavailable.')
  }
  await callRuntimeRpc(
    route.target,
    'automation.delete',
    { id: automationId },
    {
      timeoutMs: 15_000,
      ...(route.expectedEnvironmentPairingRevision === undefined
        ? {}
        : { expectedEnvironmentPairingRevision: route.expectedEnvironmentPairingRevision })
    }
  )
}

export async function runAutomationNowForTarget(
  automation: Pick<Automation, 'id' | 'runContext'>,
  sourceTarget?: AutomationHostTarget | null
): Promise<AutomationRun> {
  const target = getAutomationOwnerTarget(automation, sourceTarget)
  const result = await callRuntimeRpc<{ run: AutomationRun }>(
    target,
    'automation.runNow',
    { id: automation.id },
    { timeoutMs: 15_000 }
  )
  return result.run
}
