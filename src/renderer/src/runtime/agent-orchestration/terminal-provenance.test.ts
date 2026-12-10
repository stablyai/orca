import { describe, expect, it } from 'vitest'
import { replaceRecordEntries } from '@/store/record-transitions/keyed-record-transitions'
import { makeStructuredChatTab, makeUnifiedTab } from '@/store/slices/tabs/tab-group.test-fixture'
import type { AppState } from '@/store/types'
import { toRemoteRuntimePtyId } from '../../../../shared/remote-runtime/remote-runtime-pty-id'
import { mulberry32 } from '../../../../shared/workspace-layout/commands/workspace-layout-command.test-fixture'
import {
  computeTerminalProvenanceFullForTest,
  terminalProvenance,
  type TerminalInputs
} from './terminal-provenance'
import { computeRowIdentitiesFullForTest, rowIdentities } from './orchestration-row-identities'

const SEEDS = 200
const STEPS = 40

// Lookup-only maps: callers read them by key, so entry order is not part of the contract.
const entries = (map: Map<string, unknown>) =>
  [...map.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))

function picker(random: () => number) {
  return <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)]
}

type TerminalTabRows = NonNullable<TerminalInputs['tabsByWorktree']>[string]

describe('terminalProvenance matches a full recompute', () => {
  it('across seeded local/remote binds, PTY moves, conflicts and unannotated resyncs', () => {
    const worktrees = ['w1', 'w2', 'w3', 'w4']
    const tabIds = ['t1', 't2', 't3', 't4', 't5']
    const ptyPool = [
      'local-1',
      'local-2',
      toRemoteRuntimePtyId('p', 'env-a'),
      toRemoteRuntimePtyId('q', 'env-b'),
      'remote:%E0%A4%A@@broken',
      null
    ]
    const hosts = [undefined, 'local', 'runtime:env-a', 'runtime:env-b'] as const
    for (let seed = 1; seed <= SEEDS; seed++) {
      const random = mulberry32(seed)
      const pick = picker(random)
      const count = () => Math.floor(random() * 3)
      const genUnified = (worktreeId: string) =>
        Array.from({ length: count() }, (_, i) =>
          makeUnifiedTab({
            id: `u${i}`,
            entityId: pick(tabIds),
            worktreeId: pick([worktreeId, worktreeId, pick(worktrees)]),
            groupId: 'g',
            contentType: pick(['terminal', 'terminal', 'editor'] as const),
            executionHostId: pick(hosts)
          })
        )
      const genTabs = (): TerminalTabRows =>
        Array.from({ length: count() }, () => ({ id: pick(tabIds), ptyId: pick(ptyPool) }))
      const genPtys = () => Array.from({ length: count() }, () => pick(ptyPool) ?? 'local-x')
      let ptyIdsByTabId: AppState['ptyIdsByTabId'] = {}
      let unifiedTabsByWorktree: AppState['unifiedTabsByWorktree'] = {}
      let tabsByWorktree: NonNullable<TerminalInputs['tabsByWorktree']> = {}
      for (let step = 0; step < STEPS; step++) {
        const remove = random() < 0.2
        switch (Math.floor(random() * 7)) {
          case 0:
            ptyIdsByTabId = replaceRecordEntries<string[]>(ptyIdsByTabId, [
              [pick(tabIds), remove ? null : genPtys()]
            ])
            break
          case 1: {
            const worktreeId = pick(worktrees)
            unifiedTabsByWorktree = replaceRecordEntries<AppState['unifiedTabsByWorktree'][string]>(
              unifiedTabsByWorktree,
              [[worktreeId, remove ? null : genUnified(worktreeId)]]
            )
            break
          }
          case 2:
            tabsByWorktree = replaceRecordEntries<TerminalTabRows>(tabsByWorktree, [
              [pick(worktrees), remove ? null : genTabs()]
            ])
            break
          case 3:
            ptyIdsByTabId = { ...ptyIdsByTabId }
            break
          case 4:
            unifiedTabsByWorktree = { ...unifiedTabsByWorktree }
            break
          case 5:
            tabsByWorktree = { ...tabsByWorktree }
            break
          default:
            // A PTY moving between tabs in one write.
            ptyIdsByTabId = replaceRecordEntries<string[]>(ptyIdsByTabId, [
              [pick(tabIds), null],
              [pick(tabIds), genPtys()]
            ])
        }
        const state = { ptyIdsByTabId, unifiedTabsByWorktree, tabsByWorktree }
        const actual = terminalProvenance(state)
        expect(terminalProvenance(state)).toBe(actual)
        const expected = computeTerminalProvenanceFullForTest(state)
        const where = { seed, step }
        expect({ where, hosts: entries(actual.hosts) }).toEqual({
          where,
          hosts: entries(expected.hosts)
        })
        expect({ where, ptys: entries(actual.ptys) }).toEqual({
          where,
          ptys: entries(expected.ptys)
        })
        expect({ where, tabs: entries(actual.tabs) }).toEqual({
          where,
          tabs: entries(expected.tabs)
        })
      }
    }
  })
})

describe('rowIdentities matches a full recompute', () => {
  it('across seeded chat writes, active-twin switches, catalog bumps and host loss', () => {
    type RowState = Parameters<typeof rowIdentities>[0]
    // Owner fields plus an activity stamp, so a bump is a metadata-only catalog write.
    type CatalogRow = NonNullable<RowState['worktreesByRepo']>[string][number] & {
      lastActivityAt: number
    }
    const worktrees = ['repo-1::/a', 'repo-1::/b', 'repo-2::/c']
    const sessions = ['s1', 's2', 's3', 's4']
    const hosts = [undefined, undefined, 'local', 'runtime:env-1'] as const
    for (let seed = 1; seed <= SEEDS; seed++) {
      const random = mulberry32(seed)
      const pick = picker(random)
      const catalog = (activity: number): Record<string, CatalogRow[]> => ({
        'repo-1': [
          { id: 'repo-1::/a', repoId: 'repo-1', hostId: 'local', lastActivityAt: activity },
          {
            id: 'repo-1::/a',
            repoId: 'repo-1',
            hostId: 'runtime:env-1',
            runtimeOwnerEnvironmentId: 'env-1',
            lastActivityAt: activity
          },
          {
            id: 'repo-1::/b',
            repoId: 'repo-1',
            hostId: pick(['local', 'runtime:env-1'] as const),
            runtimeOwnerEnvironmentId: 'env-1',
            lastActivityAt: activity
          }
        ],
        'repo-2': [
          {
            id: 'repo-2::/c',
            repoId: 'repo-2',
            hostId: 'runtime:env-1',
            runtimeOwnerEnvironmentId: 'env-1',
            lastActivityAt: activity
          }
        ]
      })
      let worktreesByRepo = catalog(0)
      let unifiedTabsByWorktree: AppState['unifiedTabsByWorktree'] = {}
      let activeWorktreeId: string | null = 'repo-1::/b'
      let activeWorkspaceExecutionHostId: RowState['activeWorkspaceExecutionHostId'] = 'local'
      let runtimeEnvironments: RowState['runtimeEnvironments'] = [{ id: 'env-1' }]
      let repos: RowState['repos'] = [
        { id: 'repo-1' },
        { id: 'repo-2', executionHostId: 'runtime:env-1' }
      ]
      for (let step = 0; step < STEPS; step++) {
        switch (Math.floor(random() * 7)) {
          case 0: {
            const worktreeId = pick(worktrees)
            const chats =
              random() < 0.2
                ? null
                : Array.from({ length: Math.floor(random() * 3) }, (_, i) =>
                    makeStructuredChatTab({
                      id: `slot-${worktreeId}-${i}`,
                      entityId: pick(sessions),
                      worktreeId,
                      executionHostId: pick(hosts)
                    })
                  )
            unifiedTabsByWorktree = replaceRecordEntries<AppState['unifiedTabsByWorktree'][string]>(
              unifiedTabsByWorktree,
              [[worktreeId, chats]]
            )
            break
          }
          case 1:
            activeWorktreeId = pick([...worktrees, null])
            activeWorkspaceExecutionHostId = pick(['local', 'runtime:env-1', null] as const)
            break
          case 2:
            worktreesByRepo = replaceRecordEntries(worktreesByRepo, [
              ['repo-1', catalog(step)['repo-1']]
            ])
            break
          case 3:
            worktreesByRepo = catalog(step)
            break
          case 4:
            runtimeEnvironments = random() < 0.5 ? [] : [{ id: 'env-1' }]
            break
          case 5:
            repos = [...(repos ?? [])]
            break
          default:
            unifiedTabsByWorktree = { ...unifiedTabsByWorktree }
        }
        const state: RowState = {
          unifiedTabsByWorktree,
          repos,
          worktreesByRepo,
          runtimeEnvironments,
          activeWorktreeId,
          activeWorkspaceExecutionHostId
        }
        const actual = rowIdentities(state)
        const expected = computeRowIdentitiesFullForTest(state)
        const where = { seed, step }
        expect({ where, aliases: entries(actual.aliases) }).toEqual({
          where,
          aliases: entries(expected.aliases)
        })
        expect({ where, canonical: entries(actual.canonical) }).toEqual({
          where,
          canonical: entries(expected.canonical)
        })
        expect({ where, worktrees: entries(actual.worktrees) }).toEqual({
          where,
          worktrees: entries(expected.worktrees)
        })
      }
    }
  })
})
