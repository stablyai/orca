import type {
  AutomationCreateInput,
  AutomationUpdateInput
} from '../../../../../shared/automations/automation-definition'
import {
  AUTOMATION_LAUNCH_SETUP_RUNTIME_CAPABILITY,
  AUTOMATION_SURFACE_RUNTIME_CAPABILITY,
  AUTOMATION_OWNER_FENCING_RUNTIME_CAPABILITY,
  AUTOMATION_OWNER_FENCING_UPDATE_REQUIRED_MESSAGE,
  AUTOMATION_CREATE_IDEMPOTENCY_RUNTIME_CAPABILITY,
  AUTOMATION_EXTRA_AGENT_ARGS_RUNTIME_CAPABILITY,
  AUTOMATION_SCHEDULE_SPREAD_OPT_OUT_RUNTIME_CAPABILITY,
  AUTOMATION_SCHEDULE_SPREAD_OPT_OUT_UPDATE_REQUIRED_MESSAGE
} from '../../../../../shared/automations/automation-runtime-capabilities'
import { getRuntimeEnvironmentStatus } from '@/runtime/rpc/compatibility/runtime-compatibility-probe'
import { runtimeCompatibilityChecks } from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { AutomationAuthorityRef } from '../../../../../shared/automations/ownership/automation-owner-ref'
import type { RuntimeCapability } from '../../../../../shared/remote-runtime/protocol/protocol-version'
import {
  EXTRA_AGENT_ARGS_HOST_UPDATE_REQUIRED,
  hasExtraAgentArgs
} from '../../../../../shared/agent-launch/startup/automation-extra-agent-args'
import { automationAuthorityCatalogKey } from './automation-host-catalog-types'
import { automationHostDiagnostics } from './automation-host-diagnostics'
import { translate } from '@/i18n/i18n'

export const REQUEST_TIMEOUT_MS = 15_000

export class AutomationHostScopeUnsupportedError extends Error {
  readonly code = 'unsupported_host_scope'

  constructor(message: string) {
    super(message)
    this.name = 'AutomationHostScopeUnsupportedError'
  }
}

export const AUTHORITY_CAPABILITY_CONFIRMATION_TTL_MS = 60_000
export const AUTHORITY_CAPABILITY_CONFIRMATION_MAX = 32
type ConfirmedAuthorityCapabilities = {
  capabilities: Set<string>
  confirmedAt: number
  runtimeId?: string
  runtimeProtocolVersion?: number
}
const confirmedAuthorityCapabilities = new Map<string, ConfirmedAuthorityCapabilities>()
const inFlightCapabilityProbes = new Map<string, Promise<RuntimeStatus>>()

function capabilityProbeKey(authority: AutomationAuthorityRef & { kind: 'runtime' }): string {
  return `${authority.environmentId}:${authority.pairingRevision}`
}

function rememberAuthorityCapabilities(
  key: string,
  status: Pick<RuntimeStatus, 'capabilities' | 'runtimeId' | 'runtimeProtocolVersion'>,
  confirmedAt: number
): void {
  confirmedAuthorityCapabilities.delete(key)
  confirmedAuthorityCapabilities.set(key, {
    capabilities: new Set(status.capabilities),
    confirmedAt,
    runtimeId: status.runtimeId,
    runtimeProtocolVersion: status.runtimeProtocolVersion
  })
  while (confirmedAuthorityCapabilities.size > AUTHORITY_CAPABILITY_CONFIRMATION_MAX) {
    const oldest = confirmedAuthorityCapabilities.keys().next()
    if (oldest.done) {
      break
    }
    confirmedAuthorityCapabilities.delete(oldest.value)
  }
}

/** Test seam: capability state is module-level and must not leak between tests. */
export function resetAutomationCapabilityProbes(): void {
  confirmedAuthorityCapabilities.clear()
  inFlightCapabilityProbes.clear()
}

export async function assertAuthorityCapability(
  authority: AutomationAuthorityRef,
  capability: RuntimeCapability,
  message: string,
  options: { cacheConfirmation?: boolean } = {}
): Promise<void> {
  if (authority.kind !== 'runtime') {
    return
  }
  const useCache = options.cacheConfirmation !== false
  const key = capabilityProbeKey(authority)
  if (useCache) {
    const confirmation = confirmedAuthorityCapabilities.get(key)
    if (
      confirmation &&
      Date.now() - confirmation.confirmedAt >= AUTHORITY_CAPABILITY_CONFIRMATION_TTL_MS
    ) {
      confirmedAuthorityCapabilities.delete(key)
    } else if (confirmation?.capabilities.has(capability)) {
      // A replacement host behind the same environment must not inherit this positive.
      if (confirmedHostMatchesObserved(authority, confirmation)) {
        return
      }
      confirmedAuthorityCapabilities.delete(key)
    }
  }
  // Fencing checks never join an in-flight probe: it may predate an in-place runtime replacement.
  const status = useCache
    ? await sharedCapabilityProbe(authority, key)
    : await startCapabilityProbe(authority)
  if (useCache && status.capabilities?.length) {
    rememberAuthorityCapabilities(key, status, Date.now())
  }
  if (!status.capabilities?.includes(capability)) {
    throw new AutomationHostScopeUnsupportedError(message)
  }
}

/** The cached host is still the observed one: same runtime id and protocol as its last status. */
function confirmedHostMatchesObserved(
  authority: AutomationAuthorityRef & { kind: 'runtime' },
  confirmation: ConfirmedAuthorityCapabilities
): boolean {
  const observed = runtimeCompatibilityChecks.get(authority.environmentId.trim())?.status
  return (
    observed !== undefined &&
    observed !== null &&
    confirmation.runtimeId !== undefined &&
    observed.runtimeId === confirmation.runtimeId &&
    observed.runtimeProtocolVersion === confirmation.runtimeProtocolVersion
  )
}

function startCapabilityProbe(
  authority: AutomationAuthorityRef & { kind: 'runtime' }
): Promise<RuntimeStatus> {
  automationHostDiagnostics.recordCapabilityProbe({
    authorityKey: automationAuthorityCatalogKey(authority)
  })
  return getRuntimeEnvironmentStatus(authority.environmentId, REQUEST_TIMEOUT_MS)
}

function sharedCapabilityProbe(
  authority: AutomationAuthorityRef & { kind: 'runtime' },
  key: string
): Promise<RuntimeStatus> {
  const existing = inFlightCapabilityProbes.get(key)
  if (existing) {
    return existing
  }
  const started = startCapabilityProbe(authority)
  inFlightCapabilityProbes.set(key, started)
  void started
    .catch(() => undefined)
    .finally(() => {
      if (inFlightCapabilityProbes.get(key) === started) {
        inFlightCapabilityProbes.delete(key)
      }
    })
  return started
}

export async function assertOwnerFencingSupported(
  authority: AutomationAuthorityRef
): Promise<void> {
  await assertAuthorityCapability(
    authority,
    AUTOMATION_OWNER_FENCING_RUNTIME_CAPABILITY,
    AUTOMATION_OWNER_FENCING_UPDATE_REQUIRED_MESSAGE,
    { cacheConfirmation: false }
  )
}

export async function assertAutomationCreateIdempotencySupported(
  authority: AutomationAuthorityRef
): Promise<void> {
  await assertAuthorityCapability(
    authority,
    AUTOMATION_CREATE_IDEMPOTENCY_RUNTIME_CAPABILITY,
    translate(
      'auto.components.automations.capabilityProbe.createIdempotencyUpdateRequired',
      'Moving automations to this host requires a newer Orca server. Update the HUB and try again.'
    )
  )
}

function extraAgentArgsHostUpdateRequired(): string {
  return translate(
    'automations.extraAgentArgs.hostUpdateRequired',
    EXTRA_AGENT_ARGS_HOST_UPDATE_REQUIRED
  )
}

/** Older hosts strip the field and would run without it, so nonempty extras need the capability. */
export async function assertExtraAgentArgsSupported(
  authority: AutomationAuthorityRef,
  extraAgentArgs: string | undefined
): Promise<void> {
  if (!hasExtraAgentArgs(extraAgentArgs)) {
    return
  }
  await assertAuthorityCapability(
    authority,
    AUTOMATION_EXTRA_AGENT_ARGS_RUNTIME_CAPABILITY,
    extraAgentArgsHostUpdateRequired()
  )
}

/** Older hosts strip the opt-out and would spread a run asked to start on time, so true needs the capability. */
export async function assertScheduleSpreadOptOutSupported(
  authority: AutomationAuthorityRef,
  skipScheduleSpread: boolean | undefined
): Promise<void> {
  if (skipScheduleSpread !== true) {
    return
  }
  await assertAuthorityCapability(
    authority,
    AUTOMATION_SCHEDULE_SPREAD_OPT_OUT_RUNTIME_CAPABILITY,
    AUTOMATION_SCHEDULE_SPREAD_OPT_OUT_UPDATE_REQUIRED_MESSAGE
  )
}

/** Same gate for the legacy unfenced path, which knows only the environment id. */
export async function assertEnvironmentSupportsExtraAgentArgs(
  environmentId: string,
  extraAgentArgs: string | undefined
): Promise<void> {
  if (!hasExtraAgentArgs(extraAgentArgs)) {
    return
  }
  const status = await getRuntimeEnvironmentStatus(environmentId, REQUEST_TIMEOUT_MS)
  if (!status.capabilities?.includes(AUTOMATION_EXTRA_AGENT_ARGS_RUNTIME_CAPABILITY)) {
    throw new AutomationHostScopeUnsupportedError(extraAgentArgsHostUpdateRequired())
  }
}

/** Old hosts keep their terminal contract; an explicit chat must refuse before a move creates anything. */
export async function prepareAutomationLaunchSetup<
  T extends AutomationCreateInput | AutomationUpdateInput
>(
  authority: AutomationAuthorityRef,
  input: T
): Promise<Omit<T, 'launchSetupPatch'> & Pick<AutomationCreateInput, 'launchSetupPatch'>> {
  await assertScheduleSpreadOptOutSupported(authority, input.skipScheduleSpread)
  const { launchSetupPatch, ...legacy } = input
  if (launchSetupPatch === undefined) {
    await assertExtraAgentArgsSupported(authority, input.extraAgentArgs)
    return input
  }
  if (input.extraAgentArgs !== undefined) {
    throw new Error('Save automation arguments through one launch setup change.')
  }
  if (authority.kind === 'desktop') {
    return input
  }
  const status = await sharedCapabilityProbe(authority, capabilityProbeKey(authority))
  const modern =
    launchSetupPatch.sources !== undefined ||
    launchSetupPatch.choices !== undefined ||
    launchSetupPatch.copy !== undefined ||
    (launchSetupPatch.arguments !== undefined &&
      launchSetupPatch.arguments.kind !== 'legacy-extras')
  if (modern) {
    if (!status.capabilities?.includes(AUTOMATION_LAUNCH_SETUP_RUNTIME_CAPABILITY)) {
      throw new AutomationHostScopeUnsupportedError(
        'Update Orca on the destination host to keep these agent launch settings, or choose another agent.'
      )
    }
    return input
  }
  if (status.capabilities?.includes(AUTOMATION_SURFACE_RUNTIME_CAPABILITY)) {
    return input
  }
  if (launchSetupPatch.surface === 'chat') {
    throw new AutomationHostScopeUnsupportedError(
      'Update Orca on this host to run automations in Chat.'
    )
  }
  const extraAgentArgs =
    launchSetupPatch.arguments?.kind === 'legacy-extras'
      ? launchSetupPatch.arguments.value
      : undefined
  await assertExtraAgentArgsSupported(authority, extraAgentArgs)
  return { ...legacy, ...(extraAgentArgs !== undefined ? { extraAgentArgs } : {}) }
}
