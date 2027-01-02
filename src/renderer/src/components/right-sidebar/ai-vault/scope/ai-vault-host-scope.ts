import { useMemo, useState } from 'react'
import { getAiVaultResumeWorkspaceExecutionHostId } from '@/lib/agent-session/resume/history/ai-vault-resume-target'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  readRuntimeHostContact,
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
} from '#shared/execution-host/execution-host'
import { getHostDisplayLabelOverrides } from '#shared/execution-host/host-setting-overrides'
import type { AiVaultListResult } from '#shared/ai-vault/contracts/ai-vault-types'
import type { PublicKnownRuntimeEnvironment } from '#shared/remote-runtime/host-catalog/runtime-environments'
import type { AiVaultSessionResumeTargetState } from '@/lib/agent-session/resume/history/ai-vault-session-resume'

import { getTranslatedExecutionHostLabel } from '../../../../runtime/hosts/display/execution-host-label'
import { translate } from '@/i18n/i18n'
import { noteAiVaultHostScopeChosen } from './ai-vault-host-scope-choice'
import {
  nextAiVaultSavedHostScope,
  readAiVaultSavedHostScope,
  resolveAiVaultHostScope,
  writeAiVaultSavedHostScope
} from './ai-vault-saved-host-scope'
import type { Translate } from '@/i18n/use-translate'

export type AiVaultHostScopeOption = {
  id: ExecutionHostScope
  label: string
  renamed?: boolean
}

export function aiVaultHostScopeLabel(
  option: AiVaultHostScopeOption,
  t: Translate = translate
): string {
  return !option.renamed &&
    (option.id === LOCAL_EXECUTION_HOST_ID || option.id === ALL_EXECUTION_HOSTS_SCOPE)
    ? getTranslatedExecutionHostLabel(option.id, t)
    : option.label
}

export function useAiVaultExecutionHostScope(args: {
  activeWorktreeId: string | null
  /** False when activeWorktreeId is only the last-visited workspace, kept for its host default. */
  workspaceOpen: boolean
  /** True while the search box holds a query. */
  queryTyped?: boolean
  resumeTargetState: AiVaultSessionResumeTargetState
  availableExecutionHostScopes?: readonly ExecutionHostScope[]
}): {
  executionHostScope: ExecutionHostScope
  activeExecutionHostScope: ExecutionHostId | null
  onExecutionHostScopeChange: (scope: ExecutionHostScope) => void
} {
  const activeExecutionHostId = useMemo(
    () => getAiVaultResumeWorkspaceExecutionHostId(args.resumeTargetState, args.activeWorktreeId),
    [args.activeWorktreeId, args.resumeTargetState]
  )
  const { activeExecutionHostScope, defaultExecutionHostScope } = resolveAiVaultHostScopeDefaults(
    activeExecutionHostId,
    args.activeWorktreeId
  )
  const [savedScope, setSavedScope] = useState(readAiVaultSavedHostScope)
  const resolvedScope = resolveAiVaultHostScope({
    savedScope,
    activeExecutionHostScope,
    defaultExecutionHostScope,
    availableExecutionHostScopes: args.availableExecutionHostScopes
  })
  // A typed query stays on its host until a pick or a workspace switch; a host catalog change never moves it.
  const [queryHost, setQueryHost] = useState<{
    scope: ExecutionHostScope
    workspaceId: string | null
  } | null>(null)
  const boundScope =
    args.queryTyped && queryHost?.workspaceId === args.activeWorktreeId ? queryHost.scope : null
  if (args.queryTyped ? boundScope === null : queryHost !== null) {
    setQueryHost(
      args.queryTyped ? { scope: resolvedScope, workspaceId: args.activeWorktreeId } : null
    )
  }
  const executionHostScope = boundScope ?? resolvedScope

  const handleExecutionHostScopeChange = (nextScope: ExecutionHostScope): void => {
    noteAiVaultHostScopeChosen(nextScope)
    setQueryHost(null)
    const nextSaved = nextAiVaultSavedHostScope({
      nextScope,
      defaultExecutionHostScope,
      workspaceOpen: args.workspaceOpen
    })
    writeAiVaultSavedHostScope(nextSaved)
    setSavedScope(nextSaved)
  }

  return {
    executionHostScope,
    activeExecutionHostScope,
    onExecutionHostScopeChange: handleExecutionHostScopeChange
  }
}

/** The panel's host menu: every known host, defaulting to the workspace's own. */
export function useAiVaultPanelHostScope(
  workspaceId: string | null,
  resumeTargetState: AiVaultSessionResumeTargetState,
  queryTyped: boolean
): ReturnType<typeof useAiVaultExecutionHostScope> & {
  hostScopeOptions: AiVaultHostScopeOption[]
} {
  const runtimeEnvironments = useAppStoreKey('runtimeEnvironments')
  const runtimeHostOptions = useMemo(
    () => buildRuntimeAiVaultHostScopeOptions(runtimeEnvironments),
    [runtimeEnvironments]
  )
  const availableExecutionHostScopes = useMemo(
    () => runtimeHostOptions.map((option) => option.id),
    [runtimeHostOptions]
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
    workspaceOpen: workspaceId !== null,
    queryTyped,
    resumeTargetState,
    availableExecutionHostScopes
  })
  const { activeExecutionHostScope } = hostScope
  const hostSettingOverrides = useAppStoreKey(
    'settings',
    (settings) => settings?.hostSettingOverrides
  )
  const hostScopeOptions = useMemo(() => {
    const renames: ReadonlyMap<ExecutionHostScope, string> = getHostDisplayLabelOverrides({
      hostSettingOverrides
    })
    return buildAiVaultHostScopeOptions({ activeExecutionHostScope, runtimeHostOptions }).map(
      (option) => {
        const label = renames.get(option.id)
        return label ? { ...option, label, renamed: true } : option
      }
    )
  }, [activeExecutionHostScope, hostSettingOverrides, runtimeHostOptions])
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
