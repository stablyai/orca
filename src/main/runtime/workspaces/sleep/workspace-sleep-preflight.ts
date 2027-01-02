import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '#shared/execution-host/execution-host'
import {
  EphemeralVmFailureError,
  ephemeralVmFailure,
  pickEphemeralVmFailureCode,
  type EphemeralVmFailure
} from '#shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-failure-copy'
import { holdsUnsavedText } from '#shared/workspace-session/repeated-editor-files'
import { isPlainRecord } from '#shared/validation/plain-record'
import { worktreeIdentityKey } from '#shared/worktree/id'
import type { WorkspaceSleepTarget } from '#shared/workspace/lifecycle/workspace-sleep'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  hasClientUnsavedEditorWorktree,
  type ClientUnsavedEditorsRuntime
} from '../../../workspaces/cleanup/workspace-cleanup-client-unsaved-editors'
import type { WorkspaceBeforeSuspendResult } from '../../../ephemeral-vm/workspace-before-suspend'
import type { RuntimeHost } from '../../construction/runtime-host-contract'
import { WORKSPACE_DELETED_ERROR } from '../lifecycle/workspace-lifecycle-command'
import type { RemoteWorkspaceCall } from './remote-workspace-terminal-sleep'
import type { WorkspaceSleepPlatform } from './workspace-sleep-platform'

const REMOTE_ACTIVE_WORK_TIMEOUT_MS = 5_000

export type WorkspaceSleepPreflightDeps = {
  callEnvironment: (environmentId: string) => RemoteWorkspaceCall
  hasUnsavedEdits?: (target: WorkspaceSleepTarget) => boolean
  hasActiveLocalChat?: (worktreeId: string) => Promise<boolean>
  beforeSuspendVm?: (worktreeId: string) => Promise<WorkspaceBeforeSuspendResult>
  isWorkspaceGone?: (worktreeId: string) => boolean
}

type WorkspaceSleepPreStopDecision =
  | { ok: true }
  | { ok: false; reopened: true }
  | ({ ok: false; reopened?: false } & EphemeralVmFailure)

function isActiveChatTabStatus(value: unknown): boolean {
  if (!isPlainRecord(value) || typeof value.state !== 'string') {
    return false
  }
  return value.state === 'working' || value.state === 'blocked' || value.state === 'waiting'
}

function inspectTabListActiveWork(value: unknown): {
  hasActiveChat: boolean
  hasUnsavedEdits: boolean
} {
  if (!isPlainRecord(value)) {
    return { hasActiveChat: false, hasUnsavedEdits: false }
  }
  let hasActiveChat = false
  let hasUnsavedEdits = value.hasClientUnsavedEditors === true
  if (!Array.isArray(value.tabs)) {
    return { hasActiveChat, hasUnsavedEdits }
  }
  for (const tab of value.tabs) {
    if (!isPlainRecord(tab)) {
      continue
    }
    if (tab.type === 'agent-session' && isActiveChatTabStatus(tab.chatStatus)) {
      hasActiveChat = true
    } else if ((tab.type === 'file' || tab.type === 'markdown') && tab.isDirty === true) {
      hasUnsavedEdits = true
    }
  }
  return { hasActiveChat, hasUnsavedEdits }
}

async function inspectEnvironmentActiveWork(
  callEnvironment: (environmentId: string) => RemoteWorkspaceCall,
  environmentId: string,
  worktreeId: string
): Promise<{ hasActiveChat: boolean; hasUnsavedEdits: boolean }> {
  try {
    const reply = await callEnvironment(environmentId)(
      'session.tabs.list',
      { worktree: `id:${worktreeId}` },
      REMOTE_ACTIVE_WORK_TIMEOUT_MS
    )
    return inspectTabListActiveWork(reply)
  } catch {
    // Lost-contact or older servers must not hang or produce false active-chat blocks here.
    return { hasActiveChat: false, hasUnsavedEdits: false }
  }
}

function hasLocalUnsavedEdits(
  deps: WorkspaceSleepPreflightDeps,
  target: WorkspaceSleepTarget
): boolean {
  return target.hasUnsavedEdits === true || deps.hasUnsavedEdits?.(target) === true
}

async function checkLocalActiveWork(
  deps: WorkspaceSleepPreflightDeps,
  target: WorkspaceSleepTarget
): Promise<EphemeralVmFailure | null> {
  if (hasLocalUnsavedEdits(deps, target)) {
    return ephemeralVmFailure('sleepUnsavedEdits')
  }
  const checksLocalChat = target.chatHosts.some((host) => host.kind === 'self')
  if (checksLocalChat && deps.hasActiveLocalChat) {
    if (await deps.hasActiveLocalChat(target.worktreeId)) {
      return ephemeralVmFailure('sleepActiveChat')
    }
    // Recheck synchronously after awaiting Chat so an edit reported in flight still blocks Sleep.
    if (hasLocalUnsavedEdits(deps, target)) {
      return ephemeralVmFailure('sleepUnsavedEdits')
    }
  }
  return null
}

async function checkActiveWork(
  deps: WorkspaceSleepPreflightDeps,
  target: WorkspaceSleepTarget
): Promise<EphemeralVmFailure | null> {
  const localFailure = await checkLocalActiveWork(deps, target)
  if (localFailure) {
    return localFailure
  }
  const environmentIds = [
    ...new Set(
      target.chatHosts.flatMap((host) => (host.kind === 'environment' ? [host.environmentId] : []))
    )
  ]
  if (environmentIds.length > 0) {
    const results = await Promise.all(
      environmentIds.map((environmentId) =>
        inspectEnvironmentActiveWork(deps.callEnvironment, environmentId, target.worktreeId)
      )
    )
    if (results.some((entry) => entry.hasUnsavedEdits)) {
      return ephemeralVmFailure('sleepUnsavedEdits')
    }
    if (results.some((entry) => entry.hasActiveChat)) {
      return ephemeralVmFailure('sleepActiveChat')
    }
    // Recheck local state after remote probes settle so turns or edits started in flight block sleep.
    const postRemoteLocalFailure = await checkLocalActiveWork(deps, target)
    if (postRemoteLocalFailure) {
      return postRemoteLocalFailure
    }
  }
  return null
}

/** Checks unsaved edits, active Chat, optional recipe beforeSuspend, and re-checks races before stopping anything. */
export async function runWorkspaceSleepPreStopChecks(
  deps: WorkspaceSleepPreflightDeps,
  target: WorkspaceSleepTarget,
  reopened: () => boolean
): Promise<WorkspaceSleepPreStopDecision> {
  const initialFailure = await checkActiveWork(deps, target)
  if (initialFailure) {
    return { ok: false, ...initialFailure }
  }
  if (!deps.beforeSuspendVm) {
    return { ok: true }
  }
  const preflight = await deps.beforeSuspendVm(target.worktreeId)
  if (!preflight.ok) {
    return {
      ok: false,
      error: preflight.error,
      ...pickEphemeralVmFailureCode(preflight)
    }
  }
  if (reopened()) {
    return { ok: false, reopened: true }
  }
  if (deps.isWorkspaceGone?.(target.worktreeId)) {
    return { ok: false, error: WORKSPACE_DELETED_ERROR }
  }
  // Re-check after awaiting preflight (or its skip lookup) so newly started turns or edits are never killed.
  const postPreflightFailure = preflight.skipped
    ? await checkLocalActiveWork(deps, target)
    : await checkActiveWork(deps, target)
  if (postPreflightFailure) {
    return { ok: false, ...postPreflightFailure }
  }
  return { ok: true }
}

/** Checks connected client reports and persisted session drafts without blocking on any renderer. */
export function hasHostWorkspaceUnsavedEdits(
  host: { store?: RuntimeHost['store']; service?: ClientUnsavedEditorsRuntime } | undefined,
  target: WorkspaceSleepTarget
): boolean {
  if (!host) {
    return false
  }
  const targetKey = worktreeIdentityKey(target.worktreeId)
  if (host.service && hasClientUnsavedEditorWorktree(host.service, target.worktreeId)) {
    return true
  }
  const hostIds =
    target.terminalHost.kind === 'environment'
      ? [LOCAL_EXECUTION_HOST_ID, toRuntimeExecutionHostId(target.terminalHost.environmentId)]
      : [LOCAL_EXECUTION_HOST_ID]
  for (const hostId of hostIds) {
    const openFiles = host.store?.getWorkspaceSession(hostId)?.openFilesByWorktree
    if (!openFiles) {
      continue
    }
    for (const [id, files] of Object.entries(openFiles)) {
      if (worktreeIdentityKey(id) === targetKey && files.some(holdsUnsavedText)) {
        return true
      }
    }
  }
  return false
}

/** Queries the authoritative local structured chat host for running or starting turns. */
export async function hasActiveLocalWorkspaceChat(worktreeId: string): Promise<boolean> {
  const host = getStructuredAgentSessionHost()
  if (!host) {
    return false
  }
  const blocking = await host.sleepWorkspace.moveBlockingChats([worktreeId])
  return blocking.length > 0
}

/** Pre-stop guard for direct Suspend VM (no open panels); returns false when reopened meanwhile. */
export async function admitDirectVmSuspend(
  platform: WorkspaceSleepPlatform,
  deps: WorkspaceSleepPreflightDeps,
  worktreeId: string,
  wanted: () => boolean
): Promise<boolean> {
  const environmentId = await platform.vmEnvironmentId?.(worktreeId)
  const target: WorkspaceSleepTarget = {
    worktreeId,
    terminalHost: environmentId ? { kind: 'environment', environmentId } : { kind: 'self' },
    chatHosts: environmentId
      ? [{ kind: 'self' }, { kind: 'environment', environmentId }]
      : [{ kind: 'self' }]
  }
  const preflight = await runWorkspaceSleepPreStopChecks(deps, target, () => !wanted())
  if (!preflight.ok) {
    if (preflight.reopened) {
      return false
    }
    throw new EphemeralVmFailureError({
      error: preflight.error,
      ...pickEphemeralVmFailureCode(preflight)
    })
  }
  return wanted()
}
