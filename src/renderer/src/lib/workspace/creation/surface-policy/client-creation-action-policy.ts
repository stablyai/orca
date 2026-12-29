import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../../shared/workspace/identity/floating-workspace-id'
import { BROWSER_SCREENCAST_RUNTIME_CAPABILITY } from '../../../../../../shared/browser/runtime/browser-runtime-capabilities'
import { EMULATOR_SHARED_WORKSPACE_STREAM_CAPABILITY } from '../../../../../../shared/remote-runtime/protocol/emulator-runtime-capabilities'
import { sharedBotHostFor } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { resolveSessionTabsFrameOwnerConflict } from '@/runtime/web-session-tabs-sync/identity/session-tabs-frame-owner'
import { isPairedWebClientWindow } from '../../../../app-shell/chrome/desktop-window-chrome'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '../../ownership/worktree-runtime-owner'
import type { WorktreeRuntimeOwnerState } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { expectsBrowserClientHosting } from '../../../../../../shared/browser/client-hosting/browser-client-hosting-eligibility'
import { getOrcadSshDeployment } from '../../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { PublicKnownRuntimeEnvironment } from '../../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { RuntimeStatus } from '../../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { BrowserClientHostPlacementPreference } from '../../../../../../shared/browser/client-hosting/browser-client-host-placement'
import type { AppState } from '@/store/types'
import { readAppRuntimeStatuses } from '@/store/slices/runtime-status/views/app-runtime-status-binding'
import {
  runtimeHostStatusEntry,
  type RuntimeStatuses
} from '@/store/slices/runtime-status/views/runtime-status-subscriptions'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import { translate } from '@/i18n/i18n'
import { workspaceMemberReason } from '@/lib/workspace/ownership/bot-member-limit'

function getManagedBrowserUnavailableMessage(): string {
  return translate(
    'auto.lib.clientCreationActionPolicy.managedBrowserUnavailable',
    "Managed browser tabs are unavailable because this web client's paired runtime does not support browser streaming."
  )
}

export function getRuntimeBrowserUnavailableMessage(): string {
  return translate(
    'auto.lib.clientCreationActionPolicy.runtimeBrowserUnavailable',
    'Managed browser tabs are unavailable because the paired runtime does not support browser streaming.'
  )
}

function getOwnerConflictBrowserUnavailableMessage(): string {
  return translate(
    'auto.lib.clientCreationActionPolicy.ownerConflictBrowserUnavailable',
    'Managed browser tabs are unavailable because this worktree is owned by another runtime.'
  )
}

function getFloatingBrowserUnavailableMessage(): string {
  return translate(
    'auto.lib.clientCreationActionPolicy.floatingBrowserUnavailable',
    'Managed browser tabs are unavailable in the web client floating workspace.'
  )
}

function getLocalBrowserUnavailableMessage(): string {
  return translate(
    'auto.lib.clientCreationActionPolicy.localBrowserUnavailable',
    'Managed browser tabs in the web client must be created by a capable paired runtime.'
  )
}

function getMobileEmulatorUnavailableMessage(): string {
  return translate(
    'auto.lib.clientCreationActionPolicy.mobileEmulatorUnavailable',
    'Mobile Emulator is unavailable in the web client.'
  )
}

function getSharedHostEmulatorUnavailableMessage(): string {
  return translate(
    'auto.lib.clientCreationActionPolicy.sharedHostEmulatorUnavailable',
    "Mobile Emulator needs a newer Orca on this shared workspace's computer."
  )
}

export type ClientCreationAction = 'managed-browser' | 'mobile-emulator'
export type ClientCreationActionProvider = 'local-client' | 'paired-runtime'

export type ClientCreationActionAvailability =
  | { state: 'enabled'; provider: ClientCreationActionProvider }
  | { state: 'hidden'; reason: string }

export type ClientCreationActionPolicy = Record<
  ClientCreationAction,
  ClientCreationActionAvailability
>

export function resolveClientCreationActionPolicy(args: {
  surface: 'electron' | 'paired-web'
  runtimeStatus: Pick<RuntimeStatus, 'capabilities' | 'hostPlatform'> | null
  floatingWorkspace?: boolean
  /** The runtime places its pages on this desktop (see runtimeHostsPagesOnThisDesktop). */
  runtimeHostsPagesOnThisDesktop?: boolean
  /** The runtime is another person's shared workspace host, reached as a collaborator. */
  sharedWorkspaceHost?: boolean
  /** False when projection would refuse this runtime's frames for the workspace (e.g. a host twin). */
  canProjectPairedRuntimeBrowser?: boolean
}): ClientCreationActionPolicy {
  const canProjectPairedRuntimeBrowser = args.canProjectPairedRuntimeBrowser !== false
  const browserStreamingAvailable =
    canProjectPairedRuntimeBrowser &&
    Boolean(args.runtimeStatus?.capabilities?.includes(BROWSER_SCREENCAST_RUNTIME_CAPABILITY))
  const desktopHostedPairedRuntime =
    canProjectPairedRuntimeBrowser && Boolean(args.runtimeHostsPagesOnThisDesktop)

  if (args.surface === 'electron') {
    return {
      'managed-browser': {
        state: 'enabled',
        provider:
          browserStreamingAvailable || desktopHostedPairedRuntime
            ? 'paired-runtime'
            : 'local-client'
      },
      // A shared workspace's host from before collaborators could stream its simulator refuses them.
      'mobile-emulator':
        args.sharedWorkspaceHost &&
        !args.runtimeStatus?.capabilities?.includes(EMULATOR_SHARED_WORKSPACE_STREAM_CAPABILITY)
          ? { state: 'hidden', reason: getSharedHostEmulatorUnavailableMessage() }
          : { state: 'enabled', provider: 'local-client' }
    }
  }

  return {
    'managed-browser': args.floatingWorkspace
      ? { state: 'hidden', reason: getFloatingBrowserUnavailableMessage() }
      : browserStreamingAvailable
        ? { state: 'enabled', provider: 'paired-runtime' }
        : {
            state: 'hidden',
            reason: canProjectPairedRuntimeBrowser
              ? getManagedBrowserUnavailableMessage()
              : getOwnerConflictBrowserUnavailableMessage()
          },
    // The web preload cannot stream emulator frames, even when the host can run emulator tasks.
    'mobile-emulator': { state: 'hidden', reason: getMobileEmulatorUnavailableMessage() }
  }
}

/** Render paths pass the statuses their hook read; actions default to the owner's current map. */
export function getClientCreationActionPolicy(
  state: AppState,
  worktreeId: string | null,
  statuses: RuntimeStatuses = readAppRuntimeStatuses()
): ClientCreationActionPolicy {
  return worktreeId
    ? getWorkspaceClientCreationActionPolicy(state, worktreeId, statuses)
    : creationPolicyForRuntime(
        state,
        state.settings?.activeRuntimeEnvironmentId?.trim() ?? null,
        false,
        statuses
      )
}

export function getWorkspaceClientCreationActionPolicy(
  state: WorktreeRuntimeOwnerState & RuntimeBrowserHostingState,
  worktreeId: string,
  statuses: RuntimeStatuses = readAppRuntimeStatuses()
): ClientCreationActionPolicy {
  const floatingWorkspace = worktreeId === FLOATING_TERMINAL_WORKTREE_ID
  const memberReason = floatingWorkspace ? null : workspaceMemberReason(state, worktreeId)
  if (memberReason) {
    const hidden = { state: 'hidden', reason: memberReason } as const
    return { 'managed-browser': hidden, 'mobile-emulator': hidden }
  }
  const runtimeEnvironmentId = floatingWorkspace
    ? null
    : runtimeEnvironmentIdOrLocalUnlessTwin(state, worktreeId)
  const canProjectPairedRuntimeBrowser =
    runtimeEnvironmentId === null ||
    resolveSessionTabsFrameOwnerConflict(state, runtimeEnvironmentId, worktreeId, statuses) === null
  return creationPolicyForRuntime(
    state,
    runtimeEnvironmentId,
    floatingWorkspace,
    statuses,
    canProjectPairedRuntimeBrowser
  )
}

function creationPolicyForRuntime(
  state: RuntimeBrowserHostingState,
  runtimeEnvironmentId: string | null,
  floatingWorkspace: boolean,
  statuses: RuntimeStatuses,
  canProjectPairedRuntimeBrowser = true
): ClientCreationActionPolicy {
  const runtimeStatus = runtimeEnvironmentId ? hostStatusOf(statuses, runtimeEnvironmentId) : null

  return resolveClientCreationActionPolicy({
    surface: isPairedWebClientWindow() ? 'paired-web' : 'electron',
    runtimeStatus,
    floatingWorkspace,
    runtimeHostsPagesOnThisDesktop:
      runtimeEnvironmentId !== null &&
      runtimeHostsPagesOnThisDesktop(state, runtimeEnvironmentId, statuses),
    sharedWorkspaceHost:
      runtimeEnvironmentId !== null &&
      sharedBotHostFor({ kind: 'environment', environmentId: runtimeEnvironmentId }) !== null,
    canProjectPairedRuntimeBrowser
  })
}

type RuntimeBrowserHostingStatuses = ReadonlyMap<
  string,
  { status: Pick<RuntimeStatus, 'capabilities' | 'deviceScope'> | null }
>

/** A host's status as published, or a teammate view's (which no status map holds). */
function hostStatusOf<Status>(
  statuses: ReadonlyMap<string, { status: Status | null }>,
  environmentId: string
): Status | RuntimeStatus | null {
  return runtimeHostStatusEntry(statuses, environmentId)?.status ?? null
}

export type RuntimeBrowserHostingState = {
  runtimeEnvironments?: readonly Pick<PublicKnownRuntimeEnvironment, 'id' | 'orcadDeployment'>[]
  settings?: Pick<GlobalSettings, 'browserClientHostedRemoteEnabled'> | null
}

/** Host orcad browser pages on this desktop through runtime tunnels; managed SSH deployments retain the SSH browser route. */
export function runtimeHostsPagesOnThisDesktop(
  state: RuntimeBrowserHostingState,
  runtimeEnvironmentId: string,
  statuses: RuntimeBrowserHostingStatuses = readAppRuntimeStatuses(),
  preference?: BrowserClientHostPlacementPreference
): boolean {
  if (isPairedWebClientWindow()) {
    return false
  }
  const environment = state.runtimeEnvironments?.find((entry) => entry.id === runtimeEnvironmentId)
  if (environment && getOrcadSshDeployment(environment)) {
    return false
  }
  const status = hostStatusOf(statuses, runtimeEnvironmentId)
  return expectsBrowserClientHosting({
    environmentId: runtimeEnvironmentId,
    enabled: state.settings?.browserClientHostedRemoteEnabled !== false,
    preference,
    deviceScope: status?.deviceScope,
    capabilities: status?.capabilities
  })
}

export function assertClientCreationActionAvailable(
  state: AppState,
  worktreeId: string | null,
  action: ClientCreationAction
): void {
  const availability = getClientCreationActionPolicy(state, worktreeId)[action]
  if (availability.state !== 'enabled') {
    throw new Error(availability.reason)
  }
}

export function assertPairedRuntimeBrowserFrameOwnerAvailable(
  state: WorktreeRuntimeOwnerState,
  runtimeEnvironmentId: string,
  worktreeId: string
): void {
  if (resolveSessionTabsFrameOwnerConflict(state, runtimeEnvironmentId, worktreeId) !== null) {
    throw Object.assign(new Error(getOwnerConflictBrowserUnavailableMessage()), {
      code: 'browser_owner_unavailable'
    })
  }
}

export function assertRuntimeManagedBrowserCreationAvailable(
  state: RuntimeBrowserHostingState & WorktreeRuntimeOwnerState,
  runtimeEnvironmentId: string,
  worktreeId?: string
): void {
  if (worktreeId) {
    assertPairedRuntimeBrowserFrameOwnerAvailable(state, runtimeEnvironmentId, worktreeId)
  }
  const statuses = readAppRuntimeStatuses()
  const capabilities = hostStatusOf(statuses, runtimeEnvironmentId)?.capabilities
  if (
    !capabilities?.includes(BROWSER_SCREENCAST_RUNTIME_CAPABILITY) &&
    !runtimeHostsPagesOnThisDesktop(state, runtimeEnvironmentId, statuses)
  ) {
    throw new Error(getRuntimeBrowserUnavailableMessage())
  }
}

export function assertManagedBrowserMaterializationAllowed(
  state: AppState,
  browserRuntimeEnvironmentId: string | null | undefined
): void {
  if (!isPairedWebClientWindow()) {
    return
  }
  const runtimeEnvironmentId = browserRuntimeEnvironmentId?.trim()
  if (!runtimeEnvironmentId) {
    throw new Error(getLocalBrowserUnavailableMessage())
  }
  assertRuntimeManagedBrowserCreationAvailable(state, runtimeEnvironmentId)
}
