import { describe, expect, it } from 'vitest'
import type { Translate } from '@/i18n/use-translate'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import {
  createAiVaultHostLabelResolver,
  filterVisibleAiVaultGroups,
  hostHeaderKey,
  partitionAiVaultGroupsByHost,
  type AiVaultHostPartitionGroup
} from './ai-vault-host-groups'

type Group = AiVaultHostPartitionGroup<{ id: string; executionHostId: ExecutionHostId }>

const devbox = toRuntimeExecutionHostId('env-devbox')
const buildHost = toSshExecutionHostId('build-host')

describe('partitionAiVaultGroupsByHost', () => {
  it('adds collapsible host headers with session counts and separates identical paths across hosts', () => {
    const groups: Group[] = [
      {
        key: 'folder:/home/me/src/api',
        label: '/home/me/src/api',
        sessions: [
          { id: 's1', executionHostId: LOCAL_EXECUTION_HOST_ID },
          { id: 's2', executionHostId: devbox },
          { id: 's3', executionHostId: devbox }
        ]
      },
      {
        key: 'folder:/home/me/src/web',
        label: '/home/me/src/web',
        sessions: [{ id: 's4', executionHostId: LOCAL_EXECUTION_HOST_ID }]
      }
    ]

    const partitioned = partitionAiVaultGroupsByHost(groups, (hostId) =>
      hostId === devbox ? 'devbox' : 'Local Mac'
    )

    expect(partitioned).toEqual([
      {
        key: 'host:local',
        label: 'Local Mac',
        sessions: [],
        sessionCount: 2,
        isHostHeader: true
      },
      {
        key: 'local::folder:/home/me/src/api',
        label: '/home/me/src/api',
        sessions: [{ id: 's1', executionHostId: LOCAL_EXECUTION_HOST_ID }]
      },
      {
        key: 'local::folder:/home/me/src/web',
        label: '/home/me/src/web',
        sessions: [{ id: 's4', executionHostId: LOCAL_EXECUTION_HOST_ID }]
      },
      {
        key: `host:${devbox}`,
        label: 'devbox',
        sessions: [],
        sessionCount: 2,
        isHostHeader: true
      },
      {
        key: `${devbox}::folder:/home/me/src/api`,
        label: '/home/me/src/api',
        sessions: [
          { id: 's2', executionHostId: devbox },
          { id: 's3', executionHostId: devbox }
        ]
      }
    ])
  })

  it('omits the host header for a single host while keeping host-scoped group keys', () => {
    const groups: Group[] = [
      {
        key: 'folder:/srv/wt/project/app',
        label: '/srv/wt/project/app',
        sessions: [{ id: 's1', executionHostId: devbox }]
      }
    ]

    expect(partitionAiVaultGroupsByHost(groups)).toEqual([
      {
        key: `${devbox}::folder:/srv/wt/project/app`,
        label: '/srv/wt/project/app',
        sessions: [{ id: 's1', executionHostId: devbox }]
      }
    ])
  })

  it('passes unlabeled full-text search hits and empty groups through unchanged', () => {
    const searchHits: Group[] = [
      {
        key: 'search-results',
        label: null,
        sessions: [
          { id: 's1', executionHostId: LOCAL_EXECUTION_HOST_ID },
          { id: 's2', executionHostId: devbox }
        ]
      }
    ]
    const empty: Group[] = []

    expect(partitionAiVaultGroupsByHost(searchHits)).toBe(searchHits)
    expect(partitionAiVaultGroupsByHost(empty)).toBe(empty)
  })
})

describe('filterVisibleAiVaultGroups', () => {
  it('hides only the collapsed host header child groups until the next host header', () => {
    const groups: Group[] = [
      {
        key: hostHeaderKey(LOCAL_EXECUTION_HOST_ID),
        label: 'Local Mac',
        sessions: [],
        sessionCount: 1,
        isHostHeader: true
      },
      {
        key: 'local::folder:/repo/a',
        label: '/repo/a',
        sessions: [{ id: 's1', executionHostId: LOCAL_EXECUTION_HOST_ID }]
      },
      {
        key: hostHeaderKey(devbox),
        label: 'devbox',
        sessions: [],
        sessionCount: 2,
        isHostHeader: true
      },
      {
        key: `${devbox}::folder:/repo/a`,
        label: '/repo/a',
        sessions: [{ id: 's2', executionHostId: devbox }]
      },
      {
        key: `${devbox}::folder:/repo/b`,
        label: '/repo/b',
        sessions: [{ id: 's3', executionHostId: devbox }]
      }
    ]

    const visible = filterVisibleAiVaultGroups(
      groups,
      new Set([hostHeaderKey(devbox), 'local::folder:/repo/a'])
    )

    expect(visible.map((group) => [group.key, group.sessionCount])).toEqual([
      ['host:local', 1],
      ['local::folder:/repo/a', undefined],
      [`host:${devbox}`, 2]
    ])
  })
})

describe('createAiVaultHostLabelResolver', () => {
  it('prefers host-menu labels, translates local host labels, and falls back to id labels', () => {
    const translateHost: Translate = (key, fallback) =>
      key.startsWith('auto.components.sidebar.hostSection.') ? 'This Machine' : fallback
    const resolve = createAiVaultHostLabelResolver(
      [
        { id: LOCAL_EXECUTION_HOST_ID, label: 'Ignored Raw Local Label' },
        { id: devbox, label: 'devbox' }
      ],
      translateHost
    )

    expect(resolve(LOCAL_EXECUTION_HOST_ID)).toBe('This Machine')
    expect(resolve(devbox)).toBe('devbox')
    expect(resolve(buildHost)).toBe('build-host')
    expect(resolve(toRuntimeExecutionHostId('missing-env'))).toBe('missing-env')
  })
})
