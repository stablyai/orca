import { describe, expect, it } from 'vitest'
import { toRuntimeExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import { makeStructuredChatTab } from '../slices/tabs/tab-group.test-fixture'
import {
  wslMovedProjectKey,
  type WslMovedProject
} from '../../../../shared/wsl-move/wsl-moved-project'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import {
  canHideWslMovedEntry,
  wslMovedProjectHasHostRow,
  findWslMovedProjectForWorkspace,
  selectListedWslMovedChatWorkspaces,
  selectWslMovedChatWorkspaces
} from './wsl-moved-projects'

const P2: WslMovedProject = {
  kind: 'repo',
  id: 'p2-local',
  displayName: 'p2',
  path: '\\\\wsl.localhost\\Ubuntu\\home\\dev\\p2',
  distro: 'Ubuntu'
}
const LOCAL_KEY = `p2-local::${P2.path}`

function wslEnvironment(id: string, distro: string) {
  return publicRuntimeEnvironment({
    id,
    orcadDeployment: { kind: 'wsl', distro, localPort: 6768, remotePort: 6768 }
  })
}

function hostRow(path: string, environmentId = 'wsl-ubuntu'): Repo {
  return {
    id: 'p2-host',
    path,
    displayName: 'P2',
    badgeColor: '#000',
    addedAt: 1,
    executionHostId: toRuntimeExecutionHostId(environmentId)
  }
}

function state(repos: Repo[], chats: Tab[] = []) {
  return {
    wslMovedProjects: [P2],
    worktreesByRepo: {},
    folderWorkspaces: [],
    projectGroups: [],
    repos,
    runtimeEnvironments: [
      wslEnvironment('wsl-ubuntu', 'Ubuntu'),
      wslEnvironment('wsl-debian', 'Debian')
    ],
    unifiedTabsByWorktree: chats.length > 0 ? { [LOCAL_KEY]: chats } : {}
  }
}

function listed(catalog: ReturnType<typeof state>) {
  const entries = selectWslMovedChatWorkspaces(catalog)
  return {
    entries: selectListedWslMovedChatWorkspaces(entries, [wslMovedProjectKey(P2)], catalog),
    canHide: entries.map((entry) => canHideWslMovedEntry(catalog, entry))
  }
}

describe('a moved project re-added on its host under a new id', () => {
  // Add on host gives the project the host's own id; the entry is linked by its folder instead.
  it('is linked by a host row of the same folder', () => {
    expect(wslMovedProjectHasHostRow(state([hostRow('/home/dev//p2/')]), P2)).toBe(true)
  })

  it('keeps the entry, and its chats reachable, while it holds chats', () => {
    const chat = makeStructuredChatTab({ id: 'chat-1', worktreeId: LOCAL_KEY, entityId: 's1' })
    const catalog = state([hostRow('/home/dev/p2')], [chat])
    expect(findWslMovedProjectForWorkspace(catalog, LOCAL_KEY)).toBe(P2)
    expect(listed(catalog).entries[0]?.workspaces.map((workspace) => workspace.key)).toEqual([
      LOCAL_KEY
    ])
  })

  it('does not match the same folder on another distro, or another case', () => {
    expect(wslMovedProjectHasHostRow(state([hostRow('/home/dev/p2', 'wsl-debian')]), P2)).toBe(
      false
    )
    expect(wslMovedProjectHasHostRow(state([hostRow('/home/Dev/p2')]), P2)).toBe(false)
  })

  // A replacement without Git lists the folder as a folder project; the Git project is not there.
  it('is not linked by a folder-kind row of the same folder', () => {
    const row = { ...hostRow('/home/dev/p2'), kind: 'folder' as const }
    expect(wslMovedProjectHasHostRow(state([row]), P2)).toBe(false)
  })
})

describe('a moved folder re-added on its host', () => {
  const FOLDER: WslMovedProject = { ...P2, kind: 'folder', id: 'f-local' }
  const catalog = (repos: Repo[]) => ({ ...state(repos), wslMovedProjects: [FOLDER] })

  // Add on host registers the folder as a folder-kind repo, not a folder workspace.
  it('is linked by a folder-kind repo of the same folder', () => {
    const row = { ...hostRow('/home/dev/p2/'), kind: 'folder' as const }
    expect(wslMovedProjectHasHostRow(catalog([row]), FOLDER)).toBe(true)
  })

  it('is not linked by a git repo of the same folder, another distro, or another case', () => {
    expect(wslMovedProjectHasHostRow(catalog([hostRow('/home/dev/p2')]), FOLDER)).toBe(false)
    const folderRow = (path: string, environmentId?: string) => ({
      ...hostRow(path, environmentId),
      kind: 'folder' as const
    })
    expect(
      wslMovedProjectHasHostRow(catalog([folderRow('/home/dev/p2', 'wsl-debian')]), FOLDER)
    ).toBe(false)
    expect(wslMovedProjectHasHostRow(catalog([folderRow('/home/Dev/p2')]), FOLDER)).toBe(false)
  })
})

describe('a moved project deleted on its host', () => {
  it('lets the user hide the entry while the distro host is still registered', () => {
    const { entries, canHide } = listed(state([]))
    expect(canHide).toEqual([true])
    expect(entries).toEqual([])
  })

  it('keeps the entry, unhideable, once the distro host is removed', () => {
    const catalog = { ...state([]), runtimeEnvironments: [wslEnvironment('wsl-debian', 'Debian')] }
    const { entries, canHide } = listed(catalog)
    expect(canHide).toEqual([false])
    expect(entries.map((entry) => entry.project)).toEqual([P2])
  })
})
