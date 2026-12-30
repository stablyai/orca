import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { getAiVaultResumeWorkspaceExecutionHostId } from '@/lib/agent-session/resume/history/ai-vault-resume-target'
import { useAppStore } from '@/store/index'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { useShallow } from '@/store/shallow'
import {
  readRuntimeHostContact,
  type RuntimeHostContact
} from '@/runtime/hosts/connections/runtime-host-contact-regained'
import { findLastVisitedLiveWorkspaceId } from '@/store/slices/ui/workspace-navigation-history'
import {
  ALL_EXECUTION_HOSTS_SCOPE,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId,
  type ExecutionHostScope
} from '../../../../../../shared/execution-host/execution-host'
import type { AiVaultListResult } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import type { AiVaultSessionResumeTargetState } from '@/lib/agent-session/resume/history/ai-vault-session-resume'

import { getTranslatedExecutionHostLabel } from '../../../../runtime/hosts/display/execution-host-label'
import {
  EXECUTION_HOST_LABEL_FIELDS,
  selectExecutionHostDisplayLabel
} from '@/runtime/hosts/display/execution-host-display-label'
import { useTranslate } from '@/i18n/use-translate'
import { recomputeOn } from '@/lib/recompute-on'
import { useSharedBotHosts } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import {
  relayedWslHostsSnapshot,
  subscribeRelayedWslHosts
} from '#shared/remote-runtime/relay/relayed-wsl-hosts'
import { noteAiVaultHostScopeChosen } from './ai-vault-host-scope-choice'

export type AiVaultHostScopeOption = {
  id: ExecutionHostScope
  label: string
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
      noteAiVaultHostScopeChosen(nextScope)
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
  const t = useTranslate()
  const runtimeEnvironments = useAppStoreKey('runtimeEnvironments')
  const availableExecutionHostScopes = useMemo(
    () => runtimeEnvironments.map((environment) => toRuntimeExecutionHostId(environment.id)),
    [runtimeEnvironments]
  )
  // Why: closing the last tab leaves no workspace, which says nothing about the host; keep the last one's (#40727).
  const navHistory = useAppStoreKey('worktreeNavHistory')
  const navHistoryIndex = useAppStoreKey('worktreeNavHistoryIndex')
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
  const optionIds = useMemo(
    () => buildAiVaultHostScopeOptionIds(activeExecutionHostScope, availableExecutionHostScopes),
    [activeExecutionHostScope, availableExecutionHostScopes]
  )
  const sharedHosts = useSharedBotHosts()
  const sharedByEnvironmentId = useMemo(
    () => new Map(sharedHosts.map((host) => [host.environmentId, host])),
    [sharedHosts]
  )
  const relayedWsl = useSyncExternalStore(subscribeRelayedWslHosts, relayedWslHostsSnapshot)
  const labels = useAppStoreFields(
    EXECUTION_HOST_LABEL_FIELDS,
    useShallow((state) =>
      recomputeOn([relayedWsl, sharedByEnvironmentId], () =>
        optionIds.map((id) => {
          if (id === ALL_EXECUTION_HOSTS_SCOPE) {
            return getTranslatedExecutionHostLabel(id, t)
          }
          const parsed = parseExecutionHostId(id)
          const sharedHost =
            parsed?.kind === 'runtime'
              ? (sharedByEnvironmentId.get(parsed.environmentId) ?? null)
              : null
          return selectExecutionHostDisplayLabel(state, id, { t, sharedHost })
        })
      )
    )
  )
  const hostScopeOptions = useMemo(
    () => optionIds.map((id, index) => ({ id, label: labels[index] ?? '' })),
    [optionIds, labels]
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

function buildAiVaultHostScopeOptionIds(
  activeExecutionHostScope: ExecutionHostId | null,
  runtimeHostIds: readonly ExecutionHostId[]
): ExecutionHostScope[] {
  const ids: ExecutionHostScope[] = []
  const seen = new Set<ExecutionHostScope>()
  const add = (id: ExecutionHostScope): void => {
    if (!seen.has(id)) {
      seen.add(id)
      ids.push(id)
    }
  }
  const activeHost = activeExecutionHostScope
    ? parseExecutionHostId(activeExecutionHostScope)
    : null

  add(LOCAL_EXECUTION_HOST_ID)
  if (activeHost?.kind === 'ssh') {
    add(activeHost.id)
  }
  for (const id of runtimeHostIds) {
    add(id)
  }
  if (activeHost?.kind === 'runtime') {
    add(activeHost.id)
  }
  add(ALL_EXECUTION_HOSTS_SCOPE)

  return ids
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
