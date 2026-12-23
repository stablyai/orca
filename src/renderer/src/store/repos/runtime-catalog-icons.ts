import { getProjectIdentityKey } from '../../../../shared/project/host-setup/project-host-setup-projection'
import type { Project } from '../../../../shared/project/project-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { RepoIcon } from '../../../../shared/repository/appearance/repo-icon'
import {
  MAX_CATALOG_ICONS_PER_READ,
  type DeferredCatalogIcons,
  type CatalogIconReply
} from '../../../../shared/repository/appearance/deferred-catalog-icons'
import { callRuntimeRpc } from '../../runtime/rpc/calls/runtime-rpc-call'
import type { FetchedRepoCatalog } from './repo-catalog-merge'
import { getRepoRowIdentity } from './repo-host-identity'

type CatalogRows = { repos: readonly Repo[]; projects: readonly Project[] }
export type PendingIcons = Map<Repo | Project, string>

// Reuse unchanged uploads while their rows are live, without keeping a second image cache.
const loadedIds = new WeakMap<RepoIcon, string>()

function retainInlineIcons<T extends Repo | Project>(
  rows: readonly T[],
  refs: DeferredCatalogIcons['deferredIcons'],
  previous: readonly T[],
  key: (row: T) => string
): Map<string, string> {
  const ids = new Map<string, string>()
  if (!refs?.length) {
    return ids
  }
  const prior = new Map(previous.map((row) => [key(row), row.repoIcon]))
  for (const { index, id } of refs) {
    const row = rows[index]
    if (!row) {
      continue
    }
    const identity = key(row)
    const icon = prior.get(identity)
    // A GitHub avatar can supply project identity. Only carry forward inline uploads.
    if (icon?.type === 'image' && /^data:/i.test(icon.src)) {
      row.repoIcon = icon
    }
    ids.set(identity, id)
  }
  return ids
}

export function prepareCatalogIcons(catalog: FetchedRepoCatalog, previous: CatalogRows) {
  const projection = catalog.projectHostSetupCompatibility
  if (!catalog.deferredIcons?.length && !projection.deferredIcons?.length) {
    return
  }
  const repoIds = retainInlineIcons(
    catalog.repos,
    catalog.deferredIcons,
    previous.repos,
    getRepoRowIdentity
  )
  const projectIds = retainInlineIcons(
    projection.projects,
    projection.deferredIcons,
    previous.projects,
    (project) => project.id
  )

  // Bind writes to the published rows so a later edit or removal wins.
  return (rows: CatalogRows): PendingIcons => {
    const pending: PendingIcons = new Map()
    const add = (row: Repo | Project, id?: string): void => {
      if (id && (!row.repoIcon || loadedIds.get(row.repoIcon) !== id)) {
        pending.set(row, id)
      }
    }
    const derived = new Map<string, string | undefined>()
    for (const repo of rows.repos) {
      const id = repoIds.get(getRepoRowIdentity(repo))
      add(repo, id)
      // The first registration supplies the icon for a repo-derived project.
      const key = getProjectIdentityKey(repo)
      if (!derived.has(key)) {
        derived.set(key, id)
      }
    }
    const owned = new Set(projection.setups.map((setup) => setup.projectId))
    const repoKeys = new Set(rows.repos.map((repo) => repo.id))
    for (const project of projection.projects) {
      if (project.sourceRepoIds.some((id) => repoKeys.has(id))) {
        owned.add(project.id)
      }
      if (project.repoIcon !== undefined) {
        derived.delete(project.id)
      }
    }
    for (const project of rows.projects) {
      if (derived.has(project.id) || owned.has(project.id)) {
        add(project, projectIds.get(project.id) ?? derived.get(project.id))
      }
    }
    return pending
  }
}

export async function loadCatalogIcons(
  environmentId: string,
  pending: PendingIcons,
  isCurrent: () => boolean,
  apply: (update: (rows: CatalogRows) => CatalogRows) => void
): Promise<void> {
  const ids = [...new Set(pending.values())]
  for (let start = 0; start < ids.length && isCurrent(); start += MAX_CATALOG_ICONS_PER_READ) {
    const { icons } = await callRuntimeRpc<CatalogIconReply>(
      { kind: 'environment', environmentId },
      'project.readInlineIcons',
      { ids: ids.slice(start, start + MAX_CATALOG_ICONS_PER_READ) },
      { timeoutMs: 30_000, background: true }
    )
    if (!isCurrent()) {
      return
    }
    const restore = <T extends Repo | Project>(rows: readonly T[]): readonly T[] => {
      let next: T[] | undefined
      rows.forEach((row, index) => {
        const id = pending.get(row)
        const repoIcon = id && icons[id]
        if (!id || !repoIcon) {
          return
        }
        loadedIds.set(repoIcon, id)
        next ??= rows.slice()
        next[index] = { ...row, repoIcon }
      })
      return next ?? rows
    }
    apply(({ repos, projects }) => ({ repos: restore(repos), projects: restore(projects) }))
  }
}
