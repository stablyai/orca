import { useMemo } from 'react'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import {
  getExecutionHostLabel,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { getTranslatedExecutionHostLabel } from '../../../../runtime/hosts/display/execution-host-label'
import { aiVaultHostScopeLabel, type AiVaultHostScopeOption } from '../scope/ai-vault-host-scope'
import type { AiVaultSessionListGroup } from './ai-vault-session-filters'

const HOST_HEADER_PREFIX = 'host:'

type HostSession = { executionHostId: ExecutionHostId }

export type AiVaultHostPartitionGroup<Session extends HostSession> = {
  key: string
  label: string | null
  sessions: Session[]
  sessionCount?: number
  isHostHeader?: boolean
}

export function hostHeaderKey(hostId: ExecutionHostId): string {
  return `${HOST_HEADER_PREFIX}${hostId}`
}

export function createAiVaultHostLabelResolver(
  hostOptions: readonly AiVaultHostScopeOption[],
  t: Translate = translate
): (hostId: ExecutionHostId) => string {
  const optionLabels = new Map(
    hostOptions.map((option) => [option.id, aiVaultHostScopeLabel(option, t)])
  )
  return (hostId) => optionLabels.get(hostId) ?? getTranslatedExecutionHostLabel(hostId, t)
}

function collectHostOrder<Session extends HostSession>(
  groups: readonly AiVaultHostPartitionGroup<Session>[]
): ExecutionHostId[] {
  const hosts = new Set<ExecutionHostId>()
  for (const group of groups) {
    for (const session of group.sessions) {
      hosts.add(session.executionHostId)
    }
  }
  return [...hosts]
}

/**
 * Search hits stay one unlabeled group in rank order. One host keeps child groups only (still
 * host-keyed so collapse state survives scope switches). Two or more hosts get collapsible host
 * header rows carrying their total session count above each host's groups.
 */
export function partitionAiVaultGroupsByHost<Session extends HostSession>(
  groups: readonly AiVaultHostPartitionGroup<Session>[],
  hostLabel: (hostId: ExecutionHostId) => string = getExecutionHostLabel
): readonly AiVaultHostPartitionGroup<Session>[] {
  if (groups.every((group) => group.label === null)) {
    return groups
  }
  const hosts = collectHostOrder(groups)
  const partitioned: AiVaultHostPartitionGroup<Session>[] = []
  for (const host of hosts) {
    const childGroups: AiVaultHostPartitionGroup<Session>[] = []
    let sessionCount = 0
    for (const group of groups) {
      const sessions = group.sessions.filter((session) => session.executionHostId === host)
      if (sessions.length > 0) {
        sessionCount += sessions.length
        childGroups.push({ key: `${host}::${group.key}`, label: group.label, sessions })
      }
    }
    if (hosts.length === 1) {
      return childGroups
    }
    partitioned.push({
      key: hostHeaderKey(host),
      label: hostLabel(host),
      sessions: [],
      sessionCount,
      isHostHeader: true
    })
    partitioned.push(...childGroups)
  }
  return partitioned
}

/** Hide a collapsed host header's child groups until the next host header. */
export function filterVisibleAiVaultGroups<
  Group extends Pick<AiVaultSessionListGroup, 'key' | 'isHostHeader'>
>(groups: readonly Group[], collapsedGroups: ReadonlySet<string>): Group[] {
  const visible: Group[] = []
  let hostCollapsed = false
  for (const group of groups) {
    if (group.isHostHeader) {
      hostCollapsed = collapsedGroups.has(group.key)
      visible.push(group)
    } else if (!hostCollapsed) {
      visible.push(group)
    }
  }
  return visible
}

export function useAiVaultVisibleGroups(
  groups: readonly AiVaultSessionListGroup[],
  collapsedGroups: ReadonlySet<string>,
  hostScopeOptions: readonly AiVaultHostScopeOption[],
  t: Translate
): readonly AiVaultSessionListGroup[] {
  const hostGroups = useMemo(
    () => partitionAiVaultGroupsByHost(groups, createAiVaultHostLabelResolver(hostScopeOptions, t)),
    [groups, hostScopeOptions, t]
  )
  return useMemo(
    () => filterVisibleAiVaultGroups(hostGroups, collapsedGroups),
    [collapsedGroups, hostGroups]
  )
}
