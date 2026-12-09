import { useEffect, useMemo, useState } from 'react'
import { useAppStore } from '@/store/index'
import { jiraListProjects } from '@/runtime/jira/runtime-jira-client'
import { defaultScopeSource } from '@/runtime/hosts/selection/default-creation-host'
import { getProviderRuntimeContextKey } from '@/runtime/hosts/observations/provider-runtime-context'
import type { JiraProject, JiraSite } from '../../../../../../shared/jira/jira-types'
import type { JiraKeySites } from '../../../../../../shared/jira/jira-issue-key-links'

export type NativeChatJira = {
  sites: readonly JiraSite[]
  /** Project keys on the connected sites, for the markdown pass that links bare issue keys. */
  keySites: JiraKeySites
}

const PROJECTS_TTL_MS = 10 * 60_000
const projectLoads = new Map<string, { at: number; request: Promise<JiraProject[]> }>()

// One project read per host and site set serves every chat; a failed read is retried by the next chat.
function loadProjects(
  environmentId: string | null | undefined,
  sites: readonly JiraSite[]
): Promise<JiraProject[]> {
  const key = `${getProviderRuntimeContextKey({ activeRuntimeEnvironmentId: environmentId })}::${sites.map((site) => site.id).join(',')}`
  const cached = projectLoads.get(key)
  if (cached && Date.now() - cached.at < PROJECTS_TTL_MS) {
    return cached.request
  }
  const request = jiraListProjects(
    defaultScopeSource({ activeRuntimeEnvironmentId: environmentId }),
    'all'
  )
  projectLoads.set(key, { at: Date.now(), request })
  request.catch(() => {
    if (projectLoads.get(key)?.request === request) {
      projectLoads.delete(key)
    }
  })
  return request
}

function keySitesOf(
  projects: readonly JiraProject[],
  sites: readonly JiraSite[],
  preferredSiteId: string | null
): JiraKeySites {
  const byId = new Map(sites.map((site) => [site.id, site]))
  const keySites = new Map<string, string>()
  for (const project of projects) {
    const site =
      (project.siteId ? byId.get(project.siteId) : null) ?? (sites.length === 1 ? sites[0] : null)
    const key = project.key.toUpperCase()
    if (site && (!keySites.has(key) || site.id === preferredSiteId)) {
      keySites.set(key, site.siteUrl)
    }
  }
  return keySites
}

/** The chat host's connected Jira sites and their project keys; null until known, or with no Jira. */
export function useNativeChatJira(isVisible: boolean): NativeChatJira | null {
  const status = useAppStore((state) => state.jiraStatus)
  const checked = useAppStore((state) => state.jiraStatusChecked)
  const checkJiraConnection = useAppStore((state) => state.checkJiraConnection)
  const environmentId = useAppStore((state) => state.settings?.activeRuntimeEnvironmentId)
  const sites = status.connected ? status.sites : undefined
  const preferredSiteId =
    (status.selectedSiteId !== 'all' ? status.selectedSiteId : null) ?? status.activeSiteId ?? null
  const [loaded, setLoaded] = useState<{
    sites: readonly JiraSite[]
    projects: JiraProject[]
  } | null>(null)
  useEffect(() => {
    if (isVisible && !checked) {
      void checkJiraConnection()
    }
  }, [isVisible, checked, checkJiraConnection])
  useEffect(() => {
    if (!isVisible || !sites?.length) {
      return
    }
    let cancelled = false
    loadProjects(environmentId, sites).then(
      (projects) => !cancelled && setLoaded({ sites, projects }),
      () => {}
    )
    return () => {
      cancelled = true
    }
  }, [isVisible, environmentId, sites])
  return useMemo(
    () =>
      sites?.length && loaded?.sites === sites
        ? { sites, keySites: keySitesOf(loaded.projects, sites, preferredSiteId) }
        : null,
    [sites, loaded, preferredSiteId]
  )
}
