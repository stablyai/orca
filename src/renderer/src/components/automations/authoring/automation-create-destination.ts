/** State the storage destination explicitly. A concrete filter constrains it; All hosts may prefill only a catalog-backed executable owner, otherwise ask. Revalidate before submit so changed incarnations refuse without losing the form. */

import type {
  AutomationAuthorityRef,
  AutomationOwnerRef
} from '#shared/automations/ownership/automation-owner-ref'
import type { AutomationDestination } from '#shared/automations/ownership/automation-owner-precondition'
import {
  hostStableKey,
  isSameAutomationOwner
} from '#shared/automations/ownership/automation-owner-key'
import { getRepoSshConnectionId, parseExecutionHostId } from '#shared/execution-host/execution-host'
import { sharedBotHostFor } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import type { Repo } from '#shared/repository/repo-types'
import type {
  AutomationCatalogHydrationEvidence,
  AutomationHostCatalogEntry
} from '../hosts/automation-host-catalog-types'
import { automationAuthorityCatalogKey } from '../hosts/automation-host-catalog-types'
import {
  repoConnectionIdIn,
  type AutomationAuthorityRepoTables
} from '../hosts/automation-authority-identity'
import { automationHostRecoveryActions } from '../hosts/automation-host-status-descriptors'
import { getAutomationAuthorityTarget } from '../hosts/automation-host-client'
import { getAutomationCreateRepos } from './automation-create-projects'

export type AutomationCreateDestinationChoiceReason =
  /** No host is selected and nothing may be assumed. */
  | 'unselected'
  /** The selection is the authority's orphan bucket, which cannot own new records. */
  | 'orphan'
  /** The host is known but has no executable owner yet: ghost, unhydrated, or legacy. */
  | 'unavailable'

export type AutomationCreateDestination = {
  authority: AutomationAuthorityRef
  destination: AutomationDestination
  /** The entry the user will see named on the form before submit. */
  entry: AutomationHostCatalogEntry
}

export type AutomationCreateDestinationResolution =
  | ({ status: 'ready' } & AutomationCreateDestination)
  | { status: 'choice-required'; reason: AutomationCreateDestinationChoiceReason }

/** On a bot shared with this person, new automations are made in its chat. */
function onSharedBotHost({ stableRef: { authority } }: AutomationHostCatalogEntry): boolean {
  return (
    authority.kind === 'runtime' &&
    sharedBotHostFor({ kind: 'environment', environmentId: authority.environmentId }) !== null
  )
}

/** Share create eligibility across surfaces: require an executable owner and scoped queries so a new record can be listed and edited afterward. */
export function automationCreateHostEligible(
  entry: AutomationHostCatalogEntry
): entry is AutomationHostCatalogEntry & { owner: AutomationOwnerRef } {
  return (
    entry.kind !== 'orphan' &&
    entry.owner !== null &&
    entry.querySupport === 'scoped' &&
    entry.servedBy === undefined &&
    !onSharedBotHost(entry)
  )
}

/** The entry that holds new automations for a host key: a managed SSH host's is its Orca server's. */
export function automationCreateHostFor(
  entries: readonly AutomationHostCatalogEntry[],
  stableKey: string | null | undefined
): AutomationHostCatalogEntry | null {
  const entry = stableKey ? entries.find((candidate) => candidate.stableKey === stableKey) : null
  const server = entry?.servedBy
    ? entries.find((candidate) => candidate.stableKey === entry.servedBy)
    : null
  return server ?? entry ?? null
}

/** Offer ineligible hosts disabled with reasons so they do not appear gone; hide removed targets, the orphan bucket, and SSH hosts their Orca server stands for. */
export function automationCreateHostOffered(entry: AutomationHostCatalogEntry): boolean {
  return (
    entry.kind !== 'orphan' &&
    entry.catalogState !== 'removed' &&
    entry.servedBy === undefined &&
    !onSharedBotHost(entry)
  )
}

/** Name only authorities repaired by a server update; disabled tooltips are unreachable, and unverified targets need reconnect instead. */
export function automationCreateUpdateRequiredAuthorityLabels(
  entries: readonly AutomationHostCatalogEntry[]
): string[] {
  const labels = entries
    .filter(automationCreateHostOffered)
    .filter((entry) => !automationCreateHostEligible(entry))
    .filter((entry) => automationHostRecoveryActions(entry).authority === 'update-server')
    .map((entry) => entry.authorityLabel)
  return [...new Set(labels)]
}

export function resolveAutomationCreateDestination(
  entry: AutomationHostCatalogEntry | null | undefined
): AutomationCreateDestinationResolution {
  if (!entry) {
    return { status: 'choice-required', reason: 'unselected' }
  }
  if (entry.kind === 'orphan') {
    return { status: 'choice-required', reason: 'orphan' }
  }
  if (!automationCreateHostEligible(entry)) {
    return { status: 'choice-required', reason: 'unavailable' }
  }
  return {
    status: 'ready',
    authority: entry.owner.authority,
    destination: { selector: entry.owner.selector },
    entry
  }
}

/** Under All hosts, prefill only a resolvable workspace host; otherwise leave the choice to the user. */
export function preselectAutomationCreateHost(
  entries: readonly AutomationHostCatalogEntry[],
  selectedStableKey: string | null,
  activeWorkspaceStableKey: string | null
): AutomationHostCatalogEntry | null {
  return automationCreateHostFor(entries, selectedStableKey ?? activeWorkspaceStableKey)
}

/** Revalidate against the live catalog; report a changed incarnation without silently following it or discarding the form. */
export function revalidateAutomationCreateDestination(
  captured: AutomationCreateDestination,
  entries: readonly AutomationHostCatalogEntry[]
): AutomationCreateDestinationResolution | { status: 'stale'; entry: AutomationHostCatalogEntry } {
  const current = entries.find((entry) => entry.stableKey === captured.entry.stableKey)
  const resolved = resolveAutomationCreateDestination(current)
  if (resolved.status !== 'ready') {
    return resolved
  }
  return isSameAutomationOwner(destinationOwner(resolved), destinationOwner(captured))
    ? resolved
    : { status: 'stale', entry: resolved.entry }
}

/** Default a sole eligible host only after positive hydration evidence; another host may still be loading. */
export function soleAutomationCreateHost(
  entries: readonly AutomationHostCatalogEntry[],
  hydration: AutomationCatalogHydrationEvidence
): AutomationHostCatalogEntry | null {
  if (!hydration.runtimeCatalogSettled || !hydration.desktopSshHydrated) {
    return null
  }
  const eligible = entries.filter(automationCreateHostEligible)
  return eligible.length === 1 ? (eligible[0] ?? null) : null
}

/** The catalog host a workspace's execution host names, for the All-hosts pre-fill. */
export function automationCreateHostStableKey(hostId: string | null | undefined): string | null {
  const host = parseExecutionHostId(hostId)
  if (!host) {
    return null
  }
  if (host.kind === 'runtime') {
    return hostStableKey({
      authority: { kind: 'runtime', environmentId: host.environmentId },
      selector: { kind: 'self' }
    })
  }
  // A desktop SSH workspace is still desktop-stored; only the selector differs.
  return hostStableKey({
    authority: { kind: 'desktop' },
    selector: host.kind === 'ssh' ? { kind: 'ssh', targetId: host.targetId } : { kind: 'self' }
  })
}

/** Validate new projects against the destination authority’s repo table and fail closed on misses (repo_not_found). Stored rows use the more permissive automationAuthorityPartitionContext because their mirrors may lag. */
export function automationCreateProjectMismatch(
  tables: AutomationAuthorityRepoTables,
  destination: AutomationCreateDestination,
  projectId: string
): boolean {
  const table = tables.get(automationAuthorityCatalogKey(destination.authority))
  const selector = destination.destination.selector
  const connectionId = table
    ? repoConnectionIdIn(table, selector.kind === 'ssh' ? selector.targetId : null)(projectId)
    : undefined
  if (connectionId === undefined) {
    return true
  }
  return selector.kind === 'ssh' ? connectionId !== selector.targetId : connectionId !== null
}

/**
 * The projects a destination can hold, filtered by the rule submit already
 * enforces, so the form cannot offer a pairing its own check will refuse.
 */
export function automationCreateEligibleProjects(
  tables: AutomationAuthorityRepoTables,
  destination: AutomationCreateDestination,
  projects: readonly Repo[]
): Repo[] {
  const selector = destination.destination.selector
  const connectionId = selector.kind === 'ssh' ? selector.targetId : null
  // The tables answer by id alone, which two hosts can share.
  return getAutomationCreateRepos(
    projects,
    getAutomationAuthorityTarget(destination.authority)
  ).filter(
    (project) =>
      getRepoSshConnectionId(project) === connectionId &&
      !automationCreateProjectMismatch(tables, destination, project.id)
  )
}

function destinationOwner(value: AutomationCreateDestination): AutomationOwnerRef {
  return { authority: value.authority, selector: value.destination.selector }
}
