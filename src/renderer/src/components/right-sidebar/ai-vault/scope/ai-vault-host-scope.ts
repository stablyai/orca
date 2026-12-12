import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { onWorkspaceCleanupRunFinished } from '@/components/workspace-cleanup/events/workspace-cleanup-run-finished-window-event'
import { getAiVaultResumeWorkspaceExecutionHostId } from '@/lib/agent-session/resume/history/ai-vault-resume-target'
import { useAppStore } from '@/store/index'
import {
  readRuntimeHostContact,
  runtimeHostContactRegainedSince,
  subscribeRuntimeHostContactRegained,
  type RuntimeHostContact
} from '@/runtime/hosts/connections/runtime-host-contact-regained'
import { findLastVisitedLiveWorkspaceId } from '@/store/slices/ui/workspace-navigation-history'
import {
  ALL_EXECUTION_HOSTS_SCOPE,
  getExecutionHostLabel,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId,
  type ExecutionHostScope
} from '../../../../../../shared/execution-host/execution-host'
import type { AiVaultListResult } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import type { PublicKnownRuntimeEnvironment } from '../../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { AiVaultSessionResumeTargetState } from '../session-actions/ai-vault-session-resume'

import { getTranslatedExecutionHostLabel } from '../../../../runtime/hosts/display/execution-host-label'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'

export type AiVaultHostScopeOption = {
  id: ExecutionHostScope
  label: string
}

export function aiVaultHostScopeLabel(
  option: AiVaultHostScopeOption,
  t: Translate = translate
): string {
  return option.id === LOCAL_EXECUTION_HOST_ID || option.id === ALL_EXECUTION_HOSTS_SCOPE
    ? getTranslatedExecutionHostLabel(option.id, t)
    : option.label
}

export function useAiVaultExecutionHostScope(args: {
  activeWorktreeId: string | null
  resumeTargetState: AiVaultSessionResumeTargetState
  availableExecutionHostScopes?: readonly ExecutionHostScope[]
}): {
  executionHostScope: ExecutionHostScope
  activeExecutionHostScope: ExecutionHostId | null
  onExecutionHostScopeChange: (scope: ExecutionHostScope) => void
} {
  const userChangedHostScopeRef = useRef(false)
  const activeExecutionHostId = useMemo(
    () => getAiVaultResumeWorkspaceExecutionHostId(args.resumeTargetState, args.activeWorktreeId),
    [args.activeWorktreeId, args.resumeTargetState]
  )
  const { activeExecutionHostScope, defaultExecutionHostScope } = resolveAiVaultHostScopeDefaults(
    activeExecutionHostId,
    args.activeWorktreeId
  )
  const [executionHostScope, setExecutionHostScope] =
    useState<ExecutionHostScope>(defaultExecutionHostScope)

  useEffect(() => {
    // Preserve user choices across rerenders; reset only when the new workspace host makes them invalid.
    const allowedScopes = new Set<ExecutionHostScope>([
      LOCAL_EXECUTION_HOST_ID,
      ALL_EXECUTION_HOSTS_SCOPE,
      ...(activeExecutionHostScope ? [activeExecutionHostScope] : []),
      ...(args.availableExecutionHostScopes ?? [])
    ])
    if (!allowedScopes.has(executionHostScope)) {
      setExecutionHostScope(defaultExecutionHostScope)
      userChangedHostScopeRef.current = false
      return
    }
    if (!userChangedHostScopeRef.current && executionHostScope !== defaultExecutionHostScope) {
      setExecutionHostScope(defaultExecutionHostScope)
    }
  }, [
    activeExecutionHostScope,
    args.availableExecutionHostScopes,
    defaultExecutionHostScope,
    executionHostScope
  ])

  const handleExecutionHostScopeChange = useCallback(
    (nextScope: ExecutionHostScope) => {
      userChangedHostScopeRef.current = nextScope !== defaultExecutionHostScope
      setExecutionHostScope(nextScope)
    },
    [defaultExecutionHostScope]
  )

  return {
    executionHostScope,
    activeExecutionHostScope,
    onExecutionHostScopeChange: handleExecutionHostScopeChange
  }
}

/** The panel's host menu: every known host, defaulting to the workspace's own. */
export function useAiVaultPanelHostScope(
  workspaceId: string | null,
  resumeTargetState: AiVaultSessionResumeTargetState
): ReturnType<typeof useAiVaultExecutionHostScope> & {
  hostScopeOptions: AiVaultHostScopeOption[]
} {
  const runtimeEnvironments = useAppStore((s) => s.runtimeEnvironments)
  const runtimeHostOptions = useMemo(
    () => buildRuntimeAiVaultHostScopeOptions(runtimeEnvironments),
    [runtimeEnvironments]
  )
  const availableExecutionHostScopes = useMemo(
    () => runtimeHostOptions.map((option) => option.id),
    [runtimeHostOptions]
  )
  // Why: closing the last tab leaves no workspace, which says nothing about the host; keep the last one's (#40727).
  const navHistory = useAppStore((s) => s.worktreeNavHistory)
  const navHistoryIndex = useAppStore((s) => s.worktreeNavHistoryIndex)
  const lastVisitedWorkspaceId = useMemo(
    () =>
      workspaceId === null
        ? findLastVisitedLiveWorkspaceId(navHistory, navHistoryIndex, resumeTargetState)
        : null,
    [navHistory, navHistoryIndex, resumeTargetState, workspaceId]
  )
  const hostScope = useAiVaultExecutionHostScope({
    activeWorktreeId: workspaceId ?? lastVisitedWorkspaceId,
    resumeTargetState,
    availableExecutionHostScopes
  })
  const { activeExecutionHostScope } = hostScope
  const hostScopeOptions = useMemo(
    () => buildAiVaultHostScopeOptions({ activeExecutionHostScope, runtimeHostOptions }),
    [activeExecutionHostScope, runtimeHostOptions]
  )
  return { ...hostScope, hostScopeOptions }
}

export function resolveAiVaultHostScopeDefaults(
  activeExecutionHostId: ExecutionHostId | null,
  activeWorktreeId: string | null
): {
  activeExecutionHostScope: ExecutionHostId | null
  defaultExecutionHostScope: ExecutionHostScope
} {
  const activeExecutionHost = parseExecutionHostId(activeExecutionHostId)
  const activeExecutionHostScope: ExecutionHostId | null =
    activeExecutionHost?.kind === 'ssh' || activeExecutionHost?.kind === 'runtime'
      ? activeExecutionHost.id
      : null
  // Unknown workspace ownership must widen to all hosts, not falsely report empty local history (#13713).
  const workspaceHostUnresolved = activeWorktreeId !== null && activeExecutionHostId === null
  return {
    activeExecutionHostScope,
    defaultExecutionHostScope:
      activeExecutionHostScope ??
      (workspaceHostUnresolved ? ALL_EXECUTION_HOSTS_SCOPE : LOCAL_EXECUTION_HOST_ID)
  }
}

export function buildRuntimeAiVaultHostScopeOptions(
  runtimeEnvironments: readonly Pick<PublicKnownRuntimeEnvironment, 'id' | 'name'>[]
): AiVaultHostScopeOption[] {
  return runtimeEnvironments.map((environment) => {
    const id = toRuntimeExecutionHostId(environment.id)
    const label = environment.name.trim() || getExecutionHostLabel(id)
    return { id, label }
  })
}

export function buildAiVaultHostScopeOptions(args: {
  activeExecutionHostScope: ExecutionHostId | null
  runtimeHostOptions: readonly AiVaultHostScopeOption[]
}): AiVaultHostScopeOption[] {
  const options: AiVaultHostScopeOption[] = []
  const seen = new Set<ExecutionHostScope>()
  const add = (option: AiVaultHostScopeOption): void => {
    if (seen.has(option.id)) {
      return
    }
    seen.add(option.id)
    options.push(option)
  }
  const activeHost = args.activeExecutionHostScope
    ? parseExecutionHostId(args.activeExecutionHostScope)
    : null

  add({ id: LOCAL_EXECUTION_HOST_ID, label: getExecutionHostLabel(LOCAL_EXECUTION_HOST_ID) })
  if (activeHost?.kind === 'ssh') {
    add({ id: activeHost.id, label: getExecutionHostLabel(activeHost.id) })
  }
  for (const option of args.runtimeHostOptions) {
    add(option)
  }
  if (activeHost?.kind === 'runtime') {
    add({ id: activeHost.id, label: getExecutionHostLabel(activeHost.id) })
  }
  add({ id: ALL_EXECUTION_HOSTS_SCOPE, label: getExecutionHostLabel(ALL_EXECUTION_HOSTS_SCOPE) })

  return options
}

export type RuntimeHostContacts = ReadonlyMap<string, RuntimeHostContact>

/** Contact with each runtime host the scope scans, read as its scan is requested. */
export function readRuntimeHostContactsInScope(scope: ExecutionHostScope): RuntimeHostContacts {
  const host = parseExecutionHostId(scope)
  const environmentIds =
    scope === ALL_EXECUTION_HOSTS_SCOPE
      ? useAppStore.getState().runtimeEnvironments.map((environment) => environment.id)
      : host?.kind === 'runtime'
        ? [host.environmentId]
        : []
  return new Map(environmentIds.map((id) => [id, readRuntimeHostContact(id)]))
}

/**
 * The contact of each runtime host the result could not reach, as of its request; absent when there is none.
 * A host the catalog did not list yet at request time falls back to its contact now, so its next regain rescans.
 */
export function collectRuntimeHostIssueContacts(
  result: AiVaultListResult,
  contactsAtRequest: RuntimeHostContacts
): RuntimeHostContacts | undefined {
  const runtimeHostIssueContacts = new Map<string, RuntimeHostContact>()
  for (const issue of result.issues) {
    const host = issue.kind === 'host' ? parseExecutionHostId(issue.executionHostId) : null
    if (host?.kind === 'runtime') {
      runtimeHostIssueContacts.set(
        host.environmentId,
        contactsAtRequest.get(host.environmentId) ?? readRuntimeHostContact(host.environmentId)
      )
    }
  }
  return runtimeHostIssueContacts.size > 0 ? runtimeHostIssueContacts : undefined
}

export function sameRuntimeHostContacts(
  a: RuntimeHostContacts | undefined,
  b: RuntimeHostContacts | undefined
): boolean {
  if (a === b) {
    return true
  }
  if (!a || !b || a.size !== b.size) {
    return false
  }
  for (const [environmentId, contact] of a) {
    const other = b.get(environmentId)
    if (other?.marks !== contact.marks || other.wslReady !== contact.wslReady) {
      return false
    }
  }
  return true
}

/** Rescans once when contact is regained with a host the shown scan could not reach, after that scan was requested. */
function useAiVaultRuntimeHostRecoveryRefresh(
  runtimeHostIssueContacts: RuntimeHostContacts | undefined,
  refresh: (args: { background: boolean; force: boolean }) => Promise<void>
): void {
  useEffect(() => {
    if (!runtimeHostIssueContacts) {
      return undefined
    }
    const rescan = (): void => void refresh({ background: true, force: false })
    // Contact regained while the scan ran counts too.
    for (const [environmentId, contact] of runtimeHostIssueContacts) {
      if (runtimeHostContactRegainedSince(contact, environmentId)) {
        rescan()
        return undefined
      }
    }
    const unsubscribes: (() => void)[] = []
    const stop = (): void => unsubscribes.splice(0).forEach((unsubscribe) => unsubscribe())
    for (const environmentId of runtimeHostIssueContacts.keys()) {
      unsubscribes.push(
        subscribeRuntimeHostContactRegained(environmentId, () => {
          stop()
          rescan()
        })
      )
    }
    return stop
  }, [runtimeHostIssueContacts, refresh])
}

export function useAiVaultSessionHostRefreshEvents(
  error: string | null,
  refresh: (args: { background: boolean; force: boolean }) => Promise<void>,
  runtimeHostIssueContacts: RuntimeHostContacts | undefined
): void {
  const sshConnectedGeneration = useAppStore((s) => s.sshConnectedGeneration)
  const sshGenerationRef = useRef(sshConnectedGeneration)
  useEffect(() => {
    if (sshConnectedGeneration <= sshGenerationRef.current) {
      return
    }
    sshGenerationRef.current = sshConnectedGeneration
    if (error !== null) {
      void refresh({ background: true, force: false })
    }
  }, [sshConnectedGeneration, error, refresh])

  useAiVaultRuntimeHostRecoveryRefresh(runtimeHostIssueContacts, refresh)

  // Refocus checks the shared host cache without forcing another transcript scan.
  useEffect(() => {
    const onRefocus = (): void => {
      if (document.visibilityState !== 'visible') {
        return
      }
      void refresh({ background: true, force: false })
    }
    const unsubscribeWindowFocus = window.api.aiVault.onWindowFocused?.(onRefocus)
    document.addEventListener('visibilitychange', onRefocus)
    return () => {
      unsubscribeWindowFocus?.()
      document.removeEventListener('visibilitychange', onRefocus)
    }
  }, [refresh])

  // Workspace cleanup can delete transcripts of deleted workspaces while this list is open.
  useEffect(
    () =>
      onWorkspaceCleanupRunFinished(({ run }) => {
        if ((run.chatHistory?.deleted ?? 0) > 0) {
          void refresh({ background: true, force: false })
        }
      }),
    [refresh]
  )
}
