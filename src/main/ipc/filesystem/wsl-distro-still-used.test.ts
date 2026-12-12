import { expect, it, vi } from 'vitest'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import type { ProjectExecutionRuntimeResolution } from '../../../shared/execution-host/project-execution-runtime'

// Each project's runtime as this test sets it; a project id starting "broken" throws.
const runtimes = vi.hoisted((): Map<string, ProjectExecutionRuntimeResolution> => new Map())
vi.mock('../../workspaces/execution-host/local-folder-runtime', () => ({
  resolveLocalProjectRuntime: (_store: unknown, project: { id: string }) => {
    if (project.id.startsWith('broken')) {
      throw new Error('unresolvable runtime')
    }
    return runtimes.get(project.id) ?? { status: 'resolved', runtime: { kind: 'local-host' } }
  }
}))

const { readWslDistrosUsedByProjects } = await import('./wsl-distro-still-used')

function wslRuntime(distro: string): ProjectExecutionRuntimeResolution {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the index reads only status, kind, distro and git.
  return {
    status: 'resolved',
    runtime: { kind: 'wsl', distro }
  } as ProjectExecutionRuntimeResolution
}

function repairing(distro: string): ProjectExecutionRuntimeResolution {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the index reads only status and the preferred distro.
  return {
    status: 'repair-required',
    repair: { preferredRuntime: { kind: 'wsl', distro } }
  } as ProjectExecutionRuntimeResolution
}

type Catalog = {
  repos: { id: string; path: string }[]
  projects?: { id: string; sourceRepoIds: string[] }[]
  folders?: string[]
}

function storeWith(catalog: Catalog): RuntimeStore & { reads: Record<string, number> } {
  const reads = { getRepos: 0, getProjects: 0, getSettings: 0 }
  const stub = {
    reads,
    getRepos: () => {
      reads.getRepos++
      return catalog.repos.map((repo) => ({ ...repo }))
    },
    getFolderWorkspaces: () =>
      (catalog.folders ?? []).map((folderPath, index) => ({ id: `f${index}`, folderPath })),
    ...(catalog.projects && {
      // Like the real store: each call copies the catalog.
      getProjects: () => {
        reads.getProjects++
        return (catalog.projects ?? []).map((project) => ({ ...project }))
      },
      getSettings: () => {
        reads.getSettings++
        return {}
      }
    })
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the index reads only these lists and settings.
  return stub as unknown as RuntimeStore & { reads: Record<string, number> }
}

it('lists a distro a local project lives in, and drops it once the last one is removed', () => {
  const used = readWslDistrosUsedByProjects(
    storeWith({ repos: [{ id: 'r0', path: '\\\\wsl.localhost\\ORCA-QA-F4\\home\\qa\\proj' }] })
  )
  expect(used).toEqual(new Set(['orca-qa-f4']))
  expect(
    readWslDistrosUsedByProjects(storeWith({ repos: [{ id: 'r0', path: 'C:\\work\\app' }] }))
  ).toEqual(new Set())
})

it('counts a folder workspace in the distro even when no repo project is there', () => {
  expect(
    readWslDistrosUsedByProjects(
      storeWith({ repos: [], folders: ['\\\\wsl.localhost\\orca-qa-f4\\home\\qa\\notes'] })
    )
  ).toEqual(new Set(['orca-qa-f4']))
})

it('copies the project catalog once for 300 repos and 300 projects, not once per repo', () => {
  const repos = Array.from({ length: 300 }, (_, i) => ({ id: `r${i}`, path: `C:\\work\\app${i}` }))
  const projects = repos.map((repo, i) => ({ id: `p${i}`, sourceRepoIds: [repo.id] }))
  runtimes.set('p299', wslRuntime('orca-qa-scale'))
  const store = storeWith({ repos, projects })

  expect(readWslDistrosUsedByProjects(store)).toEqual(new Set(['orca-qa-scale']))
  expect(store.reads).toEqual({ getRepos: 1, getProjects: 1, getSettings: 1 })
})

it('keeps indexing past a project whose runtime cannot be resolved or needs repair', () => {
  runtimes.set('p-repair', repairing('orca-qa-repair'))
  runtimes.set('p-git', wslRuntime('orca-qa-git'))
  const store = storeWith({
    repos: ['r-broken', 'r-repair', 'r-git'].map((id) => ({ id, path: `C:\\work\\${id}` })),
    projects: [
      { id: 'broken-1', sourceRepoIds: ['r-broken'] },
      { id: 'p-repair', sourceRepoIds: ['r-repair'] },
      { id: 'p-git', sourceRepoIds: ['r-git'] }
    ]
  })
  vi.spyOn(console, 'warn').mockImplementation(() => {})

  // A repair-pending project still means to run in its distro, so its wait is kept.
  expect(readWslDistrosUsedByProjects(store)).toEqual(new Set(['orca-qa-repair', 'orca-qa-git']))
})
