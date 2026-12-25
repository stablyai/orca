import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it } from 'vitest'
import { createGitHubTask, createLinearTask } from '../item-detail/mobile-tasks-item-mapping'
import type { TaskListEntry } from '../mobile-tasks-project-workspace-types'
import type { RepoSummary } from '../mobile-tasks-provider-detail-types'
import { type SteadyEntriesOptions, useSteadyEntries } from './use-steady-entries'

const day = (n: number) => new Date(Date.UTC(2026, 0, n)).toISOString()

const ALPHA_REPO: RepoSummary = { id: 'repo-alpha', displayName: 'alpha', path: '/r/alpha' }
const GAMMA_REPO: RepoSummary = { id: 'repo-gamma', displayName: 'gamma', path: '/r/gamma' }
const ZETA_REPO: RepoSummary = { id: 'repo-zeta', displayName: 'zeta', path: '/r/zeta' }

const githubEntry = (repo: RepoSummary, number: number, createdDay: number): TaskListEntry => {
  const item = createGitHubTask(repo, {
    id: `${repo.id}:${number}`,
    type: 'issue',
    number,
    title: `${repo.displayName} #${number}`,
    state: 'open',
    url: `https://github.com/acme/${repo.displayName}/issues/${number}`,
    labels: [],
    createdAt: day(createdDay),
    updatedAt: day(31),
    author: null
  })
  return { type: 'item', key: item.key, item }
}

const linearEntry = (teamId: string, identifier: string, createdDay: number): TaskListEntry => {
  const item = createLinearTask({
    id: identifier,
    identifier,
    title: identifier,
    url: `https://linear.app/acme/issue/${identifier}`,
    state: { name: 'Todo', type: 'unstarted', color: '#999' },
    team: { id: teamId, name: 'Beta', key: 'ENG' },
    labels: [],
    priority: 0,
    createdAt: day(createdDay),
    updatedAt: day(31)
  })
  return { type: 'item', key: item.key, item }
}

const section = (key: string, label: string): TaskListEntry => ({
  type: 'section',
  key: `section:${key}`,
  label
})

let root: ReactTestRenderer | null = null

afterEach(() => {
  act(() => root?.unmount())
  root = null
})

function mountHarness(initial: {
  entries: TaskListEntry[]
  scrolled: boolean
  options?: SteadyEntriesOptions
}) {
  let shown: TaskListEntry[] = []
  function Harness({
    entries,
    scrolled,
    options
  }: {
    entries: TaskListEntry[]
    scrolled: boolean
    options?: SteadyEntriesOptions
  }) {
    shown = useSteadyEntries(entries, scrolled, options)
    return null
  }
  act(() => {
    root = create(<Harness {...initial} />)
  })
  return {
    keys: () => shown.map(({ key }) => key),
    entries: () => shown,
    update: (next: {
      entries: TaskListEntry[]
      scrolled: boolean
      options?: SteadyEntriesOptions
    }) => {
      act(() => {
        root!.update(<Harness {...next} />)
      })
    }
  }
}

describe('useSteadyEntries', () => {
  it('shows rows from a requested GitHub page inserted above later repositories while keeping slow sources and re-reads held back', () => {
    const alpha20 = githubEntry(ALPHA_REPO, 20, 20)
    const alpha18 = githubEntry(ALPHA_REPO, 18, 18)
    const alpha10 = githubEntry(ALPHA_REPO, 10, 10)
    const alpha8 = githubEntry(ALPHA_REPO, 8, 8)
    const alpha21 = githubEntry(ALPHA_REPO, 21, 21)
    const gamma4 = githubEntry(GAMMA_REPO, 4, 4)
    const zeta5 = githubEntry(ZETA_REPO, 5, 5)
    const linearBeta = linearEntry('team-beta', 'ENG-12', 12)
    const linearLate = linearEntry('team-beta', 'ENG-11', 11)

    const page1 = [
      section(ALPHA_REPO.id, ALPHA_REPO.displayName),
      alpha20,
      alpha18,
      section(ZETA_REPO.id, ZETA_REPO.displayName),
      zeta5
    ]
    const harness = mountHarness({
      entries: page1,
      scrolled: true,
      options: { admitGitHubPage: false, githubPageCount: 1 }
    })

    // A slow Linear stream arriving before pagination stays held back.
    const withSlowLinear = [
      section(ALPHA_REPO.id, ALPHA_REPO.displayName),
      alpha20,
      alpha18,
      section('team-beta', 'Beta'),
      linearBeta,
      section(ZETA_REPO.id, ZETA_REPO.displayName),
      zeta5
    ]
    harness.update({
      entries: withSlowLinear,
      scrolled: true,
      options: { admitGitHubPage: false, githubPageCount: 1 }
    })
    expect(harness.keys()).toEqual([
      'section:repo-alpha',
      'github:repo-alpha:issue:20',
      'github:repo-alpha:issue:18',
      'section:repo-zeta',
      'github:repo-zeta:issue:5'
    ])

    // Starting pagination keeps the rendered array identity when entries have not changed.
    const beforePaging = harness.entries()
    harness.update({
      entries: withSlowLinear,
      scrolled: true,
      options: { admitGitHubPage: true, githubPageCount: 1 }
    })
    expect(harness.entries()).toBe(beforePaging)

    // Another slow Linear row arriving during GitHub pagination still stays held back.
    const withSecondLinear = [
      section(ALPHA_REPO.id, ALPHA_REPO.displayName),
      alpha20,
      alpha18,
      section('team-beta', 'Beta'),
      linearBeta,
      linearLate,
      section(ZETA_REPO.id, ZETA_REPO.displayName),
      zeta5
    ]
    harness.update({
      entries: withSecondLinear,
      scrolled: true,
      options: { admitGitHubPage: true, githubPageCount: 1 }
    })
    expect(harness.keys()).toEqual([
      'section:repo-alpha',
      'github:repo-alpha:issue:20',
      'github:repo-alpha:issue:18',
      'section:repo-zeta',
      'github:repo-zeta:issue:5'
    ])

    // Page 2 lands (including partial/incomplete pages where githubPageCount stays 1) and shows
    // newly loaded rows in earlier repos and new repo sections, while Linear stays held back.
    const page2 = [
      section(ALPHA_REPO.id, ALPHA_REPO.displayName),
      alpha20,
      alpha18,
      alpha10,
      alpha8,
      section('team-beta', 'Beta'),
      linearBeta,
      linearLate,
      section(GAMMA_REPO.id, GAMMA_REPO.displayName),
      gamma4,
      section(ZETA_REPO.id, ZETA_REPO.displayName),
      zeta5
    ]
    harness.update({
      entries: page2,
      scrolled: true,
      options: { admitGitHubPage: false, githubPageCount: 1 }
    })
    expect(harness.keys()).toEqual([
      'section:repo-alpha',
      'github:repo-alpha:issue:20',
      'github:repo-alpha:issue:18',
      'github:repo-alpha:issue:10',
      'github:repo-alpha:issue:8',
      'section:repo-gamma',
      'github:repo-gamma:issue:4',
      'section:repo-zeta',
      'github:repo-zeta:issue:5'
    ])

    // A later background re-read adding a newer GitHub issue above stays held back until top.
    const withBackgroundRefresh = [
      section(ALPHA_REPO.id, ALPHA_REPO.displayName),
      alpha21,
      alpha20,
      alpha18,
      alpha10,
      alpha8,
      section('team-beta', 'Beta'),
      linearBeta,
      linearLate,
      section(GAMMA_REPO.id, GAMMA_REPO.displayName),
      gamma4,
      section(ZETA_REPO.id, ZETA_REPO.displayName),
      zeta5
    ]
    harness.update({
      entries: withBackgroundRefresh,
      scrolled: true,
      options: { admitGitHubPage: false, githubPageCount: 1 }
    })
    expect(harness.keys()).toEqual([
      'section:repo-alpha',
      'github:repo-alpha:issue:20',
      'github:repo-alpha:issue:18',
      'github:repo-alpha:issue:10',
      'github:repo-alpha:issue:8',
      'section:repo-gamma',
      'github:repo-gamma:issue:4',
      'section:repo-zeta',
      'github:repo-zeta:issue:5'
    ])

    // Returning to the top releases every held-back row.
    harness.update({
      entries: withBackgroundRefresh,
      scrolled: false,
      options: { admitGitHubPage: false, githubPageCount: 1 }
    })
    expect(harness.keys()).toEqual([
      'section:repo-alpha',
      'github:repo-alpha:issue:21',
      'github:repo-alpha:issue:20',
      'github:repo-alpha:issue:18',
      'github:repo-alpha:issue:10',
      'github:repo-alpha:issue:8',
      'section:team-beta',
      'linear:workspace:ENG-12',
      'linear:workspace:ENG-11',
      'section:repo-gamma',
      'github:repo-gamma:issue:4',
      'section:repo-zeta',
      'github:repo-zeta:issue:5'
    ])
  })

  it('admits a batched page count increase past page 1 but still holds back a late initial page 1', () => {
    const linearBeta = linearEntry('team-beta', 'ENG-12', 12)
    const alpha20 = githubEntry(ALPHA_REPO, 20, 20)
    const alpha10 = githubEntry(ALPHA_REPO, 10, 10)
    const zeta5 = githubEntry(ZETA_REPO, 5, 5)

    // Linear finished first while GitHub page 1 is still pending (githubPageCount = 0).
    const linearOnly = [section('team-beta', 'Beta'), linearBeta]
    const harness = mountHarness({
      entries: linearOnly,
      scrolled: true,
      options: { admitGitHubPage: false, githubPageCount: 0 }
    })

    // GitHub page 1 arrives late (0 -> 1): alpha above Beta stays held back while zeta below loads.
    const withPage1 = [
      section(ALPHA_REPO.id, ALPHA_REPO.displayName),
      alpha20,
      section('team-beta', 'Beta'),
      linearBeta,
      section(ZETA_REPO.id, ZETA_REPO.displayName),
      zeta5
    ]
    harness.update({
      entries: withPage1,
      scrolled: true,
      options: { admitGitHubPage: false, githubPageCount: 1 }
    })
    expect(harness.keys()).toEqual([
      'section:team-beta',
      'linear:workspace:ENG-12',
      'section:repo-zeta',
      'github:repo-zeta:issue:5'
    ])

    // Page 2 arrives in a single batched commit (1 -> 2): newly loaded page 2 rows (and their
    // section header) are admitted, while held-back alpha #20 from page 1 stays held back.
    const withPage2 = [
      section(ALPHA_REPO.id, ALPHA_REPO.displayName),
      alpha20,
      alpha10,
      section('team-beta', 'Beta'),
      linearBeta,
      section(ZETA_REPO.id, ZETA_REPO.displayName),
      zeta5
    ]
    harness.update({
      entries: withPage2,
      scrolled: true,
      options: { admitGitHubPage: false, githubPageCount: 2 }
    })
    expect(harness.keys()).toEqual([
      'section:repo-alpha',
      'github:repo-alpha:issue:10',
      'section:team-beta',
      'linear:workspace:ENG-12',
      'section:repo-zeta',
      'github:repo-zeta:issue:5'
    ])
  })
})
