import { useAppStore } from '@/store/index'
import { linearStatusForTarget } from '@/runtime/linear/runtime-linear-client'
import { linearListTeamsForTarget } from '@/runtime/linear/runtime-linear-project-client'
import {
  jiraListProjectsForTarget,
  jiraStatusForTarget
} from '@/runtime/jira/runtime-jira-project-client'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'

export type TerminalIssueKeyTarget =
  | { provider: 'linear'; workspaceId: string | null; organizationUrlKey: string | null }
  | { provider: 'jira'; siteId: string | null; siteUrl: string | null }

type PreferredTracker = NonNullable<GlobalSettings['terminalIssueKeyLinkPreferredTracker']>
type TrackerTargets = Map<string, TerminalIssueKeyTarget[]>

type HostIssueKeys = {
  linear: TrackerTargets
  jira: TrackerTargets
  loadedAt: number
  loading: boolean
}

const REFRESH_INTERVAL_MS = 10 * 60_000
// Why: a failed read leaves keys unlinked, so retry sooner than the normal refresh.
const FAILED_RETRY_MS = 30_000
const hosts = new Map<string, HostIssueKeys>()

function hostKey(target: RuntimeClientTarget): string {
  return target.kind === 'environment' ? `env:${target.environmentId}` : 'local'
}

function addTarget(map: TrackerTargets, key: string, target: TerminalIssueKeyTarget): void {
  const prefix = key.trim().toUpperCase()
  if (prefix) {
    map.set(prefix, [...(map.get(prefix) ?? []), target])
  }
}

async function loadLinear(target: RuntimeClientTarget): Promise<TrackerTargets> {
  const next: TrackerTargets = new Map()
  const status = await linearStatusForTarget(target)
  if (!status.connected) {
    return next
  }
  for (const team of await linearListTeamsForTarget(target, 'all')) {
    const workspaceId = team.workspaceId ?? status.activeWorkspaceId ?? null
    const workspace = status.workspaces?.find((candidate) => candidate.id === workspaceId)
    addTarget(next, team.key, {
      provider: 'linear',
      workspaceId,
      // Why: the viewer's slug belongs to the active workspace only.
      organizationUrlKey:
        workspace?.organizationUrlKey ??
        (workspaceId === status.activeWorkspaceId ? status.viewer?.organizationUrlKey : null) ??
        null
    })
  }
  return next
}

async function loadJira(target: RuntimeClientTarget): Promise<TrackerTargets> {
  const next: TrackerTargets = new Map()
  const status = await jiraStatusForTarget(target)
  if (!status.connected) {
    return next
  }
  for (const project of await jiraListProjectsForTarget(target, 'all')) {
    const siteId = project.siteId ?? status.activeSiteId ?? null
    const site = status.sites?.find((candidate) => candidate.id === siteId)
    addTarget(next, project.key, { provider: 'jira', siteId, siteUrl: site?.siteUrl ?? null })
  }
  return next
}

function settle(
  load: Promise<TrackerTargets>,
  tracker: string,
  apply: (targets: TrackerTargets) => void
): Promise<boolean> {
  return load.then(
    (targets) => {
      apply(targets)
      return true
    },
    (error: unknown) => {
      console.warn(`[terminal-issue-key] ${tracker} keys failed:`, error)
      return false
    }
  )
}

// Why background: hover must never wait on the network, so a key links once its tracker has been read.
function refreshIfStale(target: RuntimeClientTarget): HostIssueKeys {
  const key = hostKey(target)
  const entry = hosts.get(key) ?? {
    linear: new Map(),
    jira: new Map(),
    loadedAt: 0,
    loading: false
  }
  hosts.set(key, entry)
  if (!entry.loading && Date.now() - entry.loadedAt > REFRESH_INTERVAL_MS) {
    entry.loading = true
    entry.loadedAt = Date.now()
    void Promise.all([
      settle(loadLinear(target), 'Linear', (linear) => {
        entry.linear = linear
      }),
      settle(loadJira(target), 'Jira', (jira) => {
        entry.jira = jira
      })
    ]).then((loaded) => {
      entry.loading = false
      if (loaded.includes(false)) {
        entry.loadedAt = Date.now() - REFRESH_INTERVAL_MS + FAILED_RETRY_MS
      }
    })
  }
  return entry
}

function pickTarget(
  linear: TerminalIssueKeyTarget[] | undefined,
  jira: TerminalIssueKeyTarget[] | undefined,
  preferred: PreferredTracker
): TerminalIssueKeyTarget | null {
  const ordered = preferred === 'jira' ? [jira, linear] : [linear, jira]
  return ordered.find((targets) => targets?.length)?.[0] ?? null
}

export type TerminalIssueKeyIndex = {
  hasPrefix: (prefix: string) => boolean
  resolve: (prefix: string) => TerminalIssueKeyTarget | null
}

export function readTerminalIssueKeyIndex(target: RuntimeClientTarget): TerminalIssueKeyIndex {
  const entry = refreshIfStale(target)
  const preferred = useAppStore.getState().settings?.terminalIssueKeyLinkPreferredTracker ?? 'auto'
  return {
    hasPrefix: (prefix) => entry.linear.has(prefix) || entry.jira.has(prefix),
    resolve: (prefix) => pickTarget(entry.linear.get(prefix), entry.jira.get(prefix), preferred)
  }
}
