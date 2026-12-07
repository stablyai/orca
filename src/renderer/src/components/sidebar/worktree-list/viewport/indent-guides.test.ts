import { describe, expect, it } from 'vitest'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { ProjectGroup } from '../../../../../../shared/project/groups/project-group-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { PINNED_GROUP_KEY } from '../../../../../../shared/sidebar-list/sections/group-keys'
import type { RenderRow } from '../listing/render-row'
import { makeRepo, makeWorktree } from '../listing/worktree-list-lineage-card-test-fixtures'
import { getIndentGuideOffset } from '../rows/indentation'
import {
  getActiveIndentGuideKeys,
  getIndentGuideAncestors,
  getIndentGuideSegments
} from './indent-guides'

const group = (key: string, depth: number, hostId?: ExecutionHostId): RenderRow => {
  const projectGroup: ProjectGroup = {
    id: key,
    name: key,
    parentPath: null,
    connectionId: null,
    parentGroupId: null,
    createdFrom: 'manual',
    tabOrder: 0,
    isCollapsed: false,
    color: null,
    createdAt: 1,
    updatedAt: 1
  }
  return {
    type: 'header',
    key,
    count: 1,
    icon: { kind: 'project' },
    projectGroup,
    projectGroupDepth: depth,
    hostId
  }
}

const project = (key: string, depth: number, hostId?: ExecutionHostId): RenderRow => {
  const repo: Repo = {
    id: key,
    path: `/src/${key}`,
    displayName: key,
    badgeColor: '#999999',
    addedAt: 1,
    executionHostId: hostId
  }
  return {
    type: 'header',
    key,
    count: 1,
    icon: { kind: 'project' },
    repo,
    projectGroupDepth: depth,
    hostId
  }
}

const pinnedHeader = (): RenderRow => ({
  type: 'header',
  key: PINNED_GROUP_KEY,
  count: 1,
  icon: { kind: 'pinned' }
})

const hostHeader = (hostId: ExecutionHostId): RenderRow => ({
  type: 'host-header',
  key: `host:${hostId}`,
  hostId,
  kind: hostId === 'local' ? 'local' : hostId.startsWith('runtime:') ? 'runtime' : 'ssh',
  label: hostId,
  detail: '',
  health: hostId === 'local' ? 'local' : 'available',
  collapsed: false,
  count: 1
})

const card = (
  key: string,
  options?: {
    id?: string
    sectionKey?: string
    hostId?: ExecutionHostId
    runtimeOwnerEnvironmentId?: string
  }
): RenderRow => {
  const id = options?.id ?? key
  const repo = options?.hostId ? { ...makeRepo(), executionHostId: options.hostId } : makeRepo()
  const worktree = {
    ...makeWorktree({ id, displayName: key, branch: key, sortOrder: 0, instanceId: key }),
    hostId: options?.hostId,
    runtimeOwnerEnvironmentId: options?.runtimeOwnerEnvironmentId
  }
  return {
    type: 'item',
    rowKey: key,
    sectionKey: options?.sectionKey ?? 'section',
    worktree,
    repo,
    depth: 0,
    groupDepth: 0,
    isLastLineageChild: false,
    lineageChildCount: 0
  }
}

const pending = (key: string): RenderRow => ({
  type: 'pending-creation',
  key,
  creationId: key,
  repo: undefined
})

const importedNotice = (key: string): RenderRow => ({
  type: 'imported-worktrees-card',
  key,
  placement: 'repo-group',
  repo: makeRepo(),
  hiddenWorktrees: []
})

const inboxNotice = (key: string): RenderRow => ({
  type: 'new-external-worktrees-inbox',
  key,
  repo: makeRepo(),
  inboxWorktrees: []
})

// work/            group, depth 0
//   folder-card    folder workspace of the group
//   audio/         group, depth 1
//     asr          project, depth 2
//       asr-card
//   ana            project, depth 1
//     ana-card
// solo             ungrouped project
//   solo-card
const rows = [
  group('work', 0),
  card('folder-card'),
  group('audio', 1),
  project('asr', 2),
  card('asr-card'),
  project('ana', 1),
  card('ana-card'),
  project('solo', 0),
  card('solo-card')
]

const labels = (ancestors: ReturnType<typeof getIndentGuideAncestors>): string[][] =>
  ancestors.map((row) => row.map(({ key, level }) => `${key}@${level}`))

const spans = (segments: ReturnType<typeof getIndentGuideSegments>): [string, number, number][] =>
  segments
    .map(({ key, top, bottom }): [string, number, number] => [key, top, bottom])
    .sort((left, right) => left[1] - right[1] || left[0].localeCompare(right[0]))

const measured = (from: number, to: number): { index: number; start: number; end: number }[] =>
  Array.from({ length: to - from + 1 }, (_, offset) => ({
    index: from + offset,
    start: (from + offset) * 10,
    end: (from + offset + 1) * 10
  }))

describe('getIndentGuideAncestors', () => {
  it('lists the headers each row sits under, outermost first', () => {
    expect(labels(getIndentGuideAncestors(rows, 'repo'))).toEqual([
      [],
      [':work@0'],
      [':work@0'],
      [':work@0', ':audio@1'],
      [':work@0', ':audio@1', ':asr@2'],
      [':work@0'],
      [':work@0', ':ana@1'],
      [],
      [':solo@0']
    ])
  })

  it('keeps each guide at its header depth when a parent header is not shown', () => {
    const orphanRows = [group('audio', 1), project('asr', 2), card('asr-card')]
    expect(labels(getIndentGuideAncestors(orphanRows, 'repo'))).toEqual([
      [],
      [':audio@1'],
      [':audio@1', ':asr@2']
    ])
    const segments = getIndentGuideSegments(
      getIndentGuideAncestors(orphanRows, 'repo'),
      measured(0, 2),
      new Set()
    )
    expect(segments.map(({ key, level }) => `${key}@${level}`).sort()).toEqual([
      ':asr@2',
      ':audio@1'
    ])
  })

  it('leaves the icon-less Pinned section without a guide and resets open ancestors', () => {
    const withPinned = [
      pinnedHeader(),
      card('pinned-card', { sectionKey: PINNED_GROUP_KEY }),
      project('solo', 0),
      card('solo-card')
    ]
    expect(labels(getIndentGuideAncestors(withPinned, 'repo'))).toEqual([[], [], [], [':solo@0']])
  })

  it('resets the stack at host headers and isolates identical header keys per host', () => {
    const multiHost = [
      hostHeader('local'),
      project('api', 0, 'local'),
      card('local-wt', { hostId: 'local' }),
      hostHeader('ssh:gpu'),
      project('api', 0, 'ssh:gpu'),
      card('remote-wt', { hostId: 'ssh:gpu' })
    ]
    expect(labels(getIndentGuideAncestors(multiHost, 'repo'))).toEqual([
      [],
      [],
      ['local:api@0'],
      [],
      [],
      ['ssh:gpu:api@0']
    ])
  })

  it('pauses guides on notice rows without closing their enclosing headers', () => {
    const withNotices = [
      group('work', 0),
      project('api', 1),
      pending('new'),
      importedNotice('imp'),
      inboxNotice('inbox'),
      card('api-card')
    ]
    expect(labels(getIndentGuideAncestors(withNotices, 'repo'))).toEqual([
      [],
      [':work@0'],
      [],
      [],
      [],
      [':work@0', ':api@1']
    ])
  })

  it('draws no guides outside project grouping', () => {
    expect(getIndentGuideAncestors(rows, 'workspace-status')).toEqual([])
    expect(getIndentGuideAncestors(rows, 'pr-status')).toEqual([])
    expect(getIndentGuideAncestors(rows, 'none')).toEqual([])
  })

  it('clamps invalid or negative header depths to level 0', () => {
    const weirdRows = [
      project('bad-neg', -2),
      card('c1'),
      project('bad-nan', Number.NaN),
      card('c2')
    ]
    expect(labels(getIndentGuideAncestors(weirdRows, 'repo'))).toEqual([
      [],
      [':bad-neg@0'],
      [],
      [':bad-nan@0']
    ])
  })

  it('clamps depth 6->7->8 headers to max depth without crossing icons or stacking duplicate guides', () => {
    const deepRows = [group('g5', 5), group('g6', 6), group('g7', 7), project('p8', 8), card('c8')]
    const deepAncestors = getIndentGuideAncestors(deepRows, 'repo')
    expect(labels(deepAncestors)).toEqual([[], [':g5@5'], [':g5@5'], [':g5@5'], [':g5@5', ':p8@6']])

    const segments = getIndentGuideSegments(deepAncestors, measured(0, 4), new Set())
    expect(
      segments
        .map(({ key, level, top, bottom }) => [key, getIndentGuideOffset(level), top, bottom])
        .sort((left, right) => Number(left[1]) - Number(right[1]))
    ).toEqual([
      [':g5', 108, 10, 50],
      [':p8', 126, 40, 50]
    ])
  })
})

describe('getActiveIndentGuideKeys', () => {
  it('highlights the natural project tree even when the active workspace is also pinned', () => {
    const duplicated = [
      pinnedHeader(),
      card('pinned:asr-card', { id: 'asr-card', sectionKey: PINNED_GROUP_KEY }),
      group('work', 0),
      project('asr', 1),
      card('natural:asr-card', { id: 'asr-card', sectionKey: 'asr' })
    ]
    const ancestors = getIndentGuideAncestors(duplicated, 'repo')
    const active = getActiveIndentGuideKeys(duplicated, ancestors, 'asr-card', null)
    expect([...active].sort()).toEqual([':asr', ':work'])
  })

  it('disambiguates identical worktree ids across hosts', () => {
    const multiHost = [
      hostHeader('local'),
      project('api', 0, 'local'),
      card('local-wt', { id: 'main', hostId: 'local' }),
      hostHeader('ssh:gpu'),
      project('api', 0, 'ssh:gpu'),
      card('remote-wt', { id: 'main', hostId: 'ssh:gpu' })
    ]
    const ancestors = getIndentGuideAncestors(multiHost, 'repo')
    const active = getActiveIndentGuideKeys(multiHost, ancestors, 'main', 'ssh:gpu')
    expect([...active]).toEqual(['ssh:gpu:api'])
  })

  it('highlights ancestors for a paired-runtime SSH workspace and rejects unrelated hosts', () => {
    const pairedRows = [
      hostHeader('local'),
      project('api', 0, 'local'),
      card('local-wt', { id: 'main', hostId: 'local' }),
      hostHeader('runtime:hub'),
      group('work', 0, 'runtime:hub'),
      project('api', 1, 'runtime:hub'),
      card('paired-ssh-wt', {
        id: 'main',
        hostId: 'ssh:gpu',
        runtimeOwnerEnvironmentId: 'hub'
      }),
      hostHeader('runtime:other'),
      project('api', 0, 'runtime:other'),
      card('other-ssh-wt', {
        id: 'main',
        hostId: 'ssh:other',
        runtimeOwnerEnvironmentId: 'other'
      })
    ]
    const ancestors = getIndentGuideAncestors(pairedRows, 'repo')

    expect(
      [...getActiveIndentGuideKeys(pairedRows, ancestors, 'main', 'runtime:hub')].sort()
    ).toEqual(['runtime:hub:api', 'runtime:hub:work'])
    expect([
      ...getActiveIndentGuideKeys(pairedRows, ancestors, 'main', 'runtime:unrelated')
    ]).toEqual([])
    expect([...getActiveIndentGuideKeys(pairedRows, ancestors, 'main', 'ssh:unrelated')]).toEqual(
      []
    )
  })

  it('returns an empty set when ancestors lag behind rows or no workspace is active', () => {
    const ancestors = getIndentGuideAncestors(rows, 'repo')
    expect([...getActiveIndentGuideKeys(rows, ancestors, null, null)]).toEqual([])
    expect([...getActiveIndentGuideKeys(rows, ancestors.slice(0, 2), 'asr-card', null)]).toEqual([])
  })
})

describe('getIndentGuideSegments', () => {
  const ancestors = getIndentGuideAncestors(rows, 'repo')

  it('runs one guide per header, from below it to its last row', () => {
    const segments = getIndentGuideSegments(ancestors, measured(0, 8), new Set())
    expect(spans(segments)).toEqual([
      [':work', 10, 70],
      [':audio', 30, 50],
      [':asr', 40, 50],
      [':ana', 60, 70],
      [':solo', 80, 90]
    ])
  })

  it('emits no segment for collapsed or empty headers', () => {
    const emptyTree = [group('empty-a', 0), group('empty-b', 0), project('solo', 0)]
    const emptyAncestors = getIndentGuideAncestors(emptyTree, 'repo')
    expect(getIndentGuideSegments(emptyAncestors, measured(0, 2), new Set())).toEqual([])
  })

  it('marks the guides above the active row', () => {
    const active = getActiveIndentGuideKeys(rows, ancestors, 'asr-card', null)
    const segments = getIndentGuideSegments(ancestors, measured(0, 8), active)
    expect(
      segments
        .filter((segment) => segment.active)
        .map((segment) => segment.key)
        .sort()
    ).toEqual([':asr', ':audio', ':work'])
  })

  it('never bridges rows that are not measured', () => {
    const segments = getIndentGuideSegments(
      ancestors,
      [...measured(1, 2), ...measured(5, 6)],
      new Set()
    )
    expect(spans(segments)).toEqual([
      [':work', 10, 30],
      [':work', 50, 70],
      [':ana', 60, 70]
    ])
  })

  it('splits segments cleanly around notice rows', () => {
    const withNotice = [project('api', 0), card('first'), pending('new'), card('second')]
    const noticeAncestors = getIndentGuideAncestors(withNotice, 'repo')
    expect(spans(getIndentGuideSegments(noticeAncestors, measured(0, 3), new Set()))).toEqual([
      [':api', 10, 20],
      [':api', 30, 40]
    ])
  })

  it('drops non-finite, inverted, or zero-height row spans instead of emitting corrupt geometry', () => {
    const segments = getIndentGuideSegments(
      ancestors,
      [
        { index: 1, start: 10, end: 10 },
        { index: 2, start: Number.NaN, end: 30 },
        { index: 3, start: 40, end: 35 },
        { index: 4, start: 40, end: 55 }
      ],
      new Set()
    )
    expect(spans(segments)).toEqual([
      [':asr', 40, 55],
      [':audio', 40, 55],
      [':work', 40, 55]
    ])
  })

  it('places each guide under the center of its header icon up to max depth', () => {
    expect(getIndentGuideOffset(0)).toBe(18)
    expect(getIndentGuideOffset(1)).toBe(36)
    expect(getIndentGuideOffset(2)).toBe(54)
    expect(getIndentGuideOffset(6)).toBe(126)
    expect(getIndentGuideOffset(9)).toBe(126)
  })
})
