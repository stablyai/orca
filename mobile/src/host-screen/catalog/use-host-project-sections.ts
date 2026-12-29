import { useEffect } from 'react'
import * as z from 'zod'
import type { ProjectGroup } from '../../../../src/shared/project/groups/project-group-types'
import {
  ProjectSectionCatalogSchema,
  type ServedProjectSections
} from '../../../../src/shared/sidebar-list/catalog/project-section-catalog-schema'
import { defineHostQuery } from '../../query/host-query'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import {
  hostProjectGroupsRead,
  projectSectionsRead,
  readServedProjectSections
} from '../../worktree/project-sections/project-sections-operations'
import { readHostMethodReply } from '../sidebar-feed/host-sidebar-feed-operations'
import { NO_HOST_LIST_INPUT, useHostCatalogQuery } from './host-list-queries'
import type { HostScreenState } from '../use-host-screen-state'

export type HostProjectSections = {
  sections: ServedProjectSections | null
  // Read only when the desktop's catalog carries no groups (older desktops).
  groups: readonly ProjectGroup[] | null
}

export const hostProjectSectionsQuery = defineHostQuery({
  family: 'project.sections',
  fetch: async (
    client,
    _target,
    _input: typeof NO_HOST_LIST_INPUT
  ): Promise<HostProjectSections> => {
    // The desktop can serve this page to a shell that predates search.
    // Request freshness with the catalog, independently of the socket's capabilities.
    const reply = await projectSectionsRead
      .request(client, { workspaceSearch: true })
      .catch(() => null)
    const sections = readServedProjectSections(reply)
    if (sections.kind !== 'answered') {
      throw new Error('project sections unavailable')
    }
    // An older desktop's catalog carries no groups; the list then reads the host's own.
    if (sections.value?.projectGroups) {
      return { sections: sections.value, groups: null }
    }
    const groupReply = await hostProjectGroupsRead.request(client).catch(() => null)
    const groups = groupReply && readHostMethodReply(groupReply, hostProjectGroupsRead.interpret)
    return { sections: sections.value, groups: groups?.kind === 'answered' ? groups.value : null }
  },
  staleTime: 60_000,
  gcTime: 30 * 60_000,
  refetchOnWindowFocus: true,
  signal: { events: ['reposChanged'] },
  persist: {
    version: 1,
    dataSchema: z.object({
      sections: ProjectSectionCatalogSchema.nullable(),
      groups: z
        .array(z.custom<ProjectGroup>((group) => typeof group === 'object' && group !== null))
        .nullable()
    })
  }
})

// The Project catalog, read apart from repo labels so a slow or missing reply holds nothing back.
export function useHostProjectSections(args: {
  client: RpcClient | null
  hostId: string | undefined
  state: Pick<
    HostScreenState,
    | 'servedProjectSections'
    | 'setServedProjectSections'
    | 'hostProjectGroups'
    | 'setHostProjectGroups'
  >
  repoCatalogReady: boolean
  subscribed: boolean
  // The sidebar feed supplies the catalog with the rows.
  feedCarriesCatalog: boolean
}): boolean {
  const { client, hostId, state, subscribed, feedCarriesCatalog } = args
  const { setServedProjectSections, setHostProjectGroups } = state
  const { data, dataUpdatedAt, confirmed } = useHostCatalogQuery(
    hostProjectSectionsQuery,
    { hostId: hostId ?? '', client },
    { enabled: !!hostId && !feedCarriesCatalog, subscribed, refetchInterval: 60_000 }
  )
  useEffect(() => {
    if (!data) {
      return
    }
    setServedProjectSections(data.sections)
    if (data.groups) {
      setHostProjectGroups(data.groups)
    }
  }, [data, dataUpdatedAt, setServedProjectSections, setHostProjectGroups])
  if (!hostId || !subscribed) {
    return false
  }
  // Wait for the list to install this answer. Only an explicit null uses repo.list for visibility.
  return (
    feedCarriesCatalog ||
    (confirmed &&
      data !== undefined &&
      data.sections === state.servedProjectSections &&
      (!data.groups || data.groups === state.hostProjectGroups) &&
      (data.sections !== null || args.repoCatalogReady))
  )
}
