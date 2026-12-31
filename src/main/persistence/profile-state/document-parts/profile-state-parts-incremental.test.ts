import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { openProfileStateDatabase } from '../database/profile-state-database'
import { hashProfileStatePayload } from '../documents/profile-state-document-validation'
import { prepareProfileStateDomainPatches } from '../documents/profile-state-domain-patches'
import { writeProfileStateDomains } from '../documents/profile-state-domain-writes'
import {
  forgetCommittedProfileStateDomains,
  profileStateWriterPatching
} from '../documents/profile-state-patched-domains'
import {
  assembleProfileStateDomainPayload,
  matchesProfileStateDomainPayload,
  splitProfileStateDomainPathParts
} from './profile-state-document-parts'
import {
  readProfileStateSplitDocument,
  readSplitDomainWriteState
} from './profile-state-document-parts-storage'
import { applyPatchToPartsTree } from './profile-state-parts-tree'
import { readCommittedPartsTree } from './profile-state-parts-tree-storage'
import { hashPartsTreeUncached } from './profile-state-parts-tree-uncached.test-fixture'

const tempDirs: string[] = []

afterEach(() => {
  forgetCommittedProfileStateDomains()
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function openDb() {
  const dir = mkdtempSync(join(tmpdir(), 'orca-parts-incremental-'))
  tempDirs.push(dir)
  return openProfileStateDatabase(join(dir, 'profile-state.db'), 'parts-inc-test').db
}

describe('streaming round-trip check (matchesProfileStateDomainPayload)', () => {
  it('matches assembleProfileStateDomainPayload === payload for canonical and non-canonical inputs', () => {
    const cases: { value: unknown; depth: number; payload?: string; expected: boolean }[] = [
      { value: {}, depth: 1, expected: true },
      { value: {}, depth: 2, expected: true },
      { value: { a: {}, b: { c: {}, d: 1 } }, depth: 2, expected: true },
      { value: { a: 'naïve 修复 ✓', b: '\ud800' }, depth: 1, expected: true },
      { value: [1, 2, 3], depth: 1, expected: true },
      { value: 42, depth: 1, expected: true },
      { value: null, depth: 1, expected: true },
      {
        value: { a: 1, b: 2 },
        depth: 1,
        payload: '{ "a": 1, "b": 2 }',
        expected: false
      },
      {
        value: { a: 1 },
        depth: 1,
        payload: '{"a":1} ',
        expected: false
      },
      {
        value: { a: 'A' },
        depth: 1,
        payload: '{"a":"\\u0041"}',
        expected: false
      },
      {
        value: { a: 1 },
        depth: 1,
        payload: '{"a":1.0}',
        expected: false
      },
      {
        value: { a: 1 },
        depth: 1,
        payload: '{"a":1',
        expected: false
      }
    ]
    for (const testCase of cases) {
      const payload = testCase.payload ?? JSON.stringify(testCase.value)
      const splitParts = splitProfileStateDomainPathParts(testCase.value, testCase.depth)
      const legacySplit = splitParts.map(({ key, payload }) => ({ key, payload }))
      expect(matchesProfileStateDomainPayload(splitParts, payload)).toBe(testCase.expected)
      expect(assembleProfileStateDomainPayload(legacySplit) === payload).toBe(testCase.expected)
    }
  })

  it('falls back to legacy document storage when a whole payload is non-canonical JSON', () => {
    const db = openDb()
    try {
      const nonCanonical = '{ "wt-1": { "comment": "spaced" } }'
      writeProfileStateDomains(db, {
        expectedRevision: 0,
        replacements: [{ domain: 'worktreeMeta', payload: nonCanonical }],
        patching: profileStateWriterPatching
      })
      expect(readSplitDomainWriteState(db, 'worktreeMeta')).toEqual({ kind: 'unsplit' })
    } finally {
      db.close()
    }
  })
})

describe('incremental parts tree patching and hashing parity', () => {
  it('preserves exact DB rows and SHA-256 parity across updates, appends, removes, reorders, and empties', () => {
    const db = openDb()
    try {
      const state: Record<string, unknown> = {}
      for (let i = 0; i < 200; i++) {
        state[`k-${String(i).padStart(3, '0')}`] = { v: i }
      }
      let rev = writeProfileStateDomains(db, {
        expectedRevision: 0,
        replacements: [{ domain: 'worktreeMeta', payload: JSON.stringify(state) }],
        patching: profileStateWriterPatching
      }).revision

      const assertParity = () => {
        const expectedJson = JSON.stringify(state)
        const expectedHash = hashProfileStatePayload(expectedJson)
        const doc = readProfileStateSplitDocument(db, 'worktreeMeta', 1)
        expect(doc?.payload).toBe(expectedJson)
        expect(doc?.contentHash).toBe(expectedHash)
        const reread = readCommittedPartsTree(db, 'worktreeMeta', {
          contentHash: expectedHash,
          revision: rev,
          legacyRevision: 1
        })
        expect(hashPartsTreeUncached(reread.root)).toBe(expectedHash)
      }

      const patch = (operations: Parameters<typeof writeProfileStateDomains>[1]['patches']) => {
        rev = writeProfileStateDomains(db, {
          expectedRevision: rev,
          replacements: [],
          patches: operations,
          patching: profileStateWriterPatching
        }).revision
        assertParity()
      }

      // 1. Update last key (seeds checkpoints on first patch), then update last key again (uses checkpoint).
      state['k-199'] = { v: 1990 }
      patch([
        {
          domain: 'worktreeMeta',
          operations: [{ kind: 'set', path: ['k-199'], payload: '{"v":1990}' }]
        }
      ])
      state['k-199'] = { v: 1991 }
      patch([
        {
          domain: 'worktreeMeta',
          operations: [{ kind: 'set', path: ['k-199'], payload: '{"v":1991}' }]
        }
      ])

      // 2. Update first key (index 0) and middle key (index 100).
      state['k-000'] = { v: -1 }
      patch([
        {
          domain: 'worktreeMeta',
          operations: [{ kind: 'set', path: ['k-000'], payload: '{"v":-1}' }]
        }
      ])
      state['k-100'] = { v: 1000 }
      patch([
        {
          domain: 'worktreeMeta',
          operations: [{ kind: 'set', path: ['k-100'], payload: '{"v":1000}' }]
        }
      ])

      // 3. Append a new non-array-index key at depth 1.
      state['k-new'] = { v: 999 }
      patch([
        {
          domain: 'worktreeMeta',
          operations: [{ kind: 'set', path: ['k-new'], payload: '{"v":999}' }]
        }
      ])

      // 4. Remove a middle key and update a later key in the same patch.
      delete state['k-120']
      state['k-199'] = { v: 1992 }
      patch([
        {
          domain: 'worktreeMeta',
          operations: [
            { kind: 'remove', path: ['k-120'] },
            { kind: 'set', path: ['k-199'], payload: '{"v":1992}' }
          ]
        }
      ])

      // 5. Insert an array-index key (reorders ahead of string keys in native JSON order).
      state['0'] = { v: 0 }
      patch([
        {
          domain: 'worktreeMeta',
          operations: [{ kind: 'set', path: ['0'], payload: '{"v":0}' }]
        }
      ])

      // 6. Remove and re-insert the same key in one patch (moves key to end).
      delete state['k-001']
      state['k-001'] = { v: 11 }
      patch([
        {
          domain: 'worktreeMeta',
          operations: [
            { kind: 'remove', path: ['k-001'] },
            { kind: 'set', path: ['k-001'], payload: '{"v":11}' }
          ]
        }
      ])

      // 7. Explicit reorder op.
      const reorderedKeys = Object.keys(state).filter((k) => k !== '0')
      const [firstNonIndex, ...rest] = reorderedKeys
      const newOrder = ['0', ...rest, firstNonIndex!]
      const nextState: Record<string, unknown> = {}
      for (const key of newOrder) {
        nextState[key] = state[key]
      }
      for (const key of Object.keys(state)) {
        delete state[key]
      }
      Object.assign(state, nextState)
      patch([
        {
          domain: 'worktreeMeta',
          operations: [{ kind: 'order', path: [], keys: newOrder }]
        }
      ])
    } finally {
      db.close()
    }
  })

  it('handles depth-2 workspaceSession leaf/node transitions and rollback safely', () => {
    const db = openDb()
    try {
      const session: {
        activeTabId: string | null
        tabsByWorktree: Record<string, { id: string }[]>
      } = {
        activeTabId: 't-0',
        tabsByWorktree: {}
      }
      for (let i = 0; i < 150; i++) {
        session.tabsByWorktree[`wt-${String(i).padStart(3, '0')}`] = [{ id: `t-${i}` }]
      }
      let rev = writeProfileStateDomains(db, {
        expectedRevision: 0,
        replacements: [{ domain: 'workspaceSession', payload: JSON.stringify(session) }],
        patching: profileStateWriterPatching
      }).revision

      // Patch 1: update nested leaf (seeds checkpoints).
      session.tabsByWorktree['wt-149'] = [{ id: 't-149-a' }]
      rev = writeProfileStateDomains(db, {
        expectedRevision: rev,
        replacements: [],
        patches: [
          {
            domain: 'workspaceSession',
            operations: [
              { kind: 'set', path: ['tabsByWorktree', 'wt-149'], payload: '[{"id":"t-149-a"}]' }
            ]
          }
        ],
        patching: profileStateWriterPatching
      }).revision

      // Patch 2: update nested leaf again (reuses depth-2 checkpoint) + roll back on bad second op.
      expect(() =>
        writeProfileStateDomains(db, {
          expectedRevision: rev,
          replacements: [{ domain: 'settings', payload: '{"bad":true}' }],
          patches: [
            {
              domain: 'workspaceSession',
              operations: [
                {
                  kind: 'set',
                  path: ['tabsByWorktree', 'wt-149'],
                  payload: '[{"id":"rolled-back"}]'
                },
                { kind: 'remove', path: ['tabsByWorktree', 'missing-wt'] }
              ]
            }
          ],
          patching: profileStateWriterPatching
        })
      ).toThrow('Profile state patch removal is missing')

      // After rollback, DB still holds Patch 1 and a subsequent valid patch succeeds.
      expect(readProfileStateSplitDocument(db, 'workspaceSession', 1)?.payload).toBe(
        JSON.stringify(session)
      )
      session.tabsByWorktree['wt-149'] = [{ id: 't-149-b' }]
      rev = writeProfileStateDomains(db, {
        expectedRevision: rev,
        replacements: [],
        patches: [
          {
            domain: 'workspaceSession',
            operations: [
              { kind: 'set', path: ['tabsByWorktree', 'wt-149'], payload: '[{"id":"t-149-b"}]' }
            ]
          }
        ],
        patching: profileStateWriterPatching
      }).revision
      expect(readProfileStateSplitDocument(db, 'workspaceSession', 1)?.payload).toBe(
        JSON.stringify(session)
      )
    } finally {
      db.close()
    }
  })

  it('preserves exact order, hash parity, and rollback across multi-key and tail nested appends', () => {
    const db = openDb()
    try {
      const session: {
        tabsByWorktree: Record<string, { id: string }[]>
        terminalLayoutsByTabId: Record<string, { activeLeafId: string }>
        activeTabId: string
      } = {
        tabsByWorktree: {
          'wt-0': [{ id: 't-0' }],
          'wt-1': [{ id: 't-1' }]
        },
        terminalLayoutsByTabId: {
          't-0': { activeLeafId: 'leaf-0' },
          't-1': { activeLeafId: 'leaf-1' }
        },
        activeTabId: 't-0'
      }
      let rev = writeProfileStateDomains(db, {
        expectedRevision: 0,
        replacements: [{ domain: 'workspaceSession', payload: JSON.stringify(session) }],
        patching: profileStateWriterPatching
      }).revision

      const assertParity = () => {
        const expectedJson = JSON.stringify(session)
        const expectedHash = hashProfileStatePayload(expectedJson)
        const doc = readProfileStateSplitDocument(db, 'workspaceSession', 1)
        expect(doc?.payload).toBe(expectedJson)
        expect(doc?.contentHash).toBe(expectedHash)
        const reread = readCommittedPartsTree(db, 'workspaceSession', {
          contentHash: expectedHash,
          revision: rev,
          legacyRevision: 1
        })
        expect(hashPartsTreeUncached(reread.root)).toBe(expectedHash)
      }

      // Multiple nested appends across two sub-maps plus an update and a subsequent edit to a new key.
      session.tabsByWorktree['wt-2'] = [{ id: 't-2' }]
      session.tabsByWorktree['wt-3'] = [{ id: 't-3-final' }]
      session.terminalLayoutsByTabId['t-2'] = { activeLeafId: 'leaf-2' }
      session.activeTabId = 't-2'
      rev = writeProfileStateDomains(db, {
        expectedRevision: rev,
        replacements: [],
        patches: [
          {
            domain: 'workspaceSession',
            operations: [
              { kind: 'set', path: ['tabsByWorktree', 'wt-2'], payload: '[{"id":"t-2"}]' },
              { kind: 'set', path: ['tabsByWorktree', 'wt-3'], payload: '[{"id":"t-3-draft"}]' },
              { kind: 'set', path: ['tabsByWorktree', 'wt-3'], payload: '[{"id":"t-3-final"}]' },
              {
                kind: 'set',
                path: ['terminalLayoutsByTabId', 't-2'],
                payload: '{"activeLeafId":"leaf-2"}'
              },
              { kind: 'set', path: ['activeTabId'], payload: '"t-2"' }
            ]
          }
        ],
        patching: profileStateWriterPatching
      }).revision
      assertParity()

      // Removing a key after a nested append in the same patch and rolling back on a failing op.
      expect(() =>
        writeProfileStateDomains(db, {
          expectedRevision: rev,
          replacements: [],
          patches: [
            {
              domain: 'workspaceSession',
              operations: [
                { kind: 'set', path: ['tabsByWorktree', 'wt-rollback'], payload: '[{"id":"rb"}]' },
                { kind: 'remove', path: ['tabsByWorktree', 'does-not-exist'] }
              ]
            }
          ],
          patching: profileStateWriterPatching
        })
      ).toThrow('Profile state patch removal is missing')
      assertParity()

      // Seed a tail map, then combine a true tail nested append (beforeKey === undefined) + root scalar append.
      const tailSession: Record<string, unknown> = {
        ...session,
        extraMap: { a: 1 }
      }
      rev = writeProfileStateDomains(db, {
        expectedRevision: rev,
        replacements: [],
        patches: [
          {
            domain: 'workspaceSession',
            operations: [{ kind: 'set', path: ['extraMap'], payload: '{"a":1}' }]
          }
        ],
        patching: profileStateWriterPatching
      }).revision

      const tailPatch = {
        domain: 'workspaceSession',
        operations: [
          { kind: 'set' as const, path: ['extraMap', 'b'], payload: '2' },
          { kind: 'set' as const, path: ['tailFlag'], payload: 'true' }
        ]
      }
      const beforeTailDoc = readProfileStateSplitDocument(db, 'workspaceSession', 1)!
      const probeTree = readCommittedPartsTree(db, 'workspaceSession', {
        contentHash: beforeTailDoc.contentHash,
        revision: rev,
        legacyRevision: 1
      })
      const [preparedTailPatch] = prepareProfileStateDomainPatches([tailPatch])
      const probeResult = applyPatchToPartsTree(probeTree.root, preparedTailPatch!, 2)
      expect(probeResult.leafDelta).toBeDefined()
      expect(probeResult.leafDelta?.nestedAppends).toHaveLength(1)
      expect(probeResult.leafDelta?.nestedAppends[0]?.key).toBe('["extraMap","b"]')
      expect(probeResult.leafDelta?.nestedAppends[0]?.beforeKey).toBeUndefined()
      expect(probeResult.leafDelta?.appended.has('["tailFlag"]')).toBe(true)

      tailSession.extraMap = { a: 1, b: 2 }
      tailSession.tailFlag = true
      rev = writeProfileStateDomains(db, {
        expectedRevision: rev,
        replacements: [],
        patches: [tailPatch],
        patching: profileStateWriterPatching
      }).revision
      const expectedAfterTail = JSON.stringify(tailSession)
      const afterTailDoc = readProfileStateSplitDocument(db, 'workspaceSession', 1)
      expect(afterTailDoc?.payload).toBe(expectedAfterTail)
      expect(afterTailDoc?.contentHash).toBe(hashProfileStatePayload(expectedAfterTail))
    } finally {
      db.close()
    }
  })
})
