import { describe, expect, it } from 'vitest'
import {
  correlateOpenCodeSessionOwners,
  OPENCODE_CREATE_SKEW_MS
} from './opencode-session-correlation'

describe('correlateOpenCodeSessionOwners', () => {
  it('inherits parent owner even when child appears before parent in the same round', () => {
    const t0 = 1_000_000
    const results = correlateOpenCodeSessionOwners({
      sessions: [
        // Child sorts before parent (e.g. same-ms tie with lower id or newest-first input).
        { id: 'a-child', directory: '/repo', createdAtMs: t0 + 500_000, parentId: 'z-parent' },
        { id: 'z-parent', directory: '/repo', createdAtMs: t0, parentId: null }
      ],
      panes: [
        { paneKey: 'tab-1:pane-a', directory: '/repo' },
        { paneKey: 'tab-2:pane-b', directory: '/repo' }
      ],
      clients: [
        {
          paneKey: 'tab-1:pane-a',
          startedAtMs: t0 - 1_000,
          lastSeenAliveMs: t0 + 600_000,
          argv: ['opencode']
        },
        {
          paneKey: 'tab-2:pane-b',
          startedAtMs: t0 + OPENCODE_CREATE_SKEW_MS + 10_000,
          lastSeenAliveMs: t0 + 600_000,
          argv: ['opencode']
        }
      ],
      knownOwners: new Map()
    })

    expect(results).toEqual([
      { sessionId: 'z-parent', paneKey: 'tab-1:pane-a', basis: 'creation-correlation' },
      { sessionId: 'a-child', paneKey: 'tab-1:pane-a', basis: 'creation-correlation' }
    ])
  })

  it('prevents misattribution when an out-of-order child matches a different pane', () => {
    const t0 = 2_000_000
    const results = correlateOpenCodeSessionOwners({
      sessions: [
        { id: 'grandchild', directory: '/other', createdAtMs: t0 + 20_000, parentId: 'child' },
        { id: 'child', directory: '/other', createdAtMs: t0 + 10_000, parentId: 'root' },
        { id: 'root', directory: '/repo-a', createdAtMs: t0, parentId: null }
      ],
      panes: [
        { paneKey: 'tab-1:pane-a', directory: '/repo-a' },
        { paneKey: 'tab-2:pane-b', directory: '/other' }
      ],
      clients: [
        {
          paneKey: 'tab-1:pane-a',
          startedAtMs: t0 - 1_000,
          lastSeenAliveMs: t0 + 30_000,
          argv: ['opencode']
        },
        {
          paneKey: 'tab-2:pane-b',
          startedAtMs: t0 - 1_000,
          lastSeenAliveMs: t0 + 30_000,
          argv: ['opencode']
        }
      ],
      knownOwners: new Map()
    })

    expect(results).toEqual([
      { sessionId: 'root', paneKey: 'tab-1:pane-a', basis: 'single-pane-directory' },
      { sessionId: 'child', paneKey: 'tab-1:pane-a', basis: 'creation-correlation' },
      { sessionId: 'grandchild', paneKey: 'tab-1:pane-a', basis: 'creation-correlation' }
    ])
  })

  it('handles cyclic parent pointers safely without infinite recursion', () => {
    const t0 = 3_000_000
    const results = correlateOpenCodeSessionOwners({
      sessions: [
        { id: 's-1', directory: '/repo', createdAtMs: t0, parentId: 's-2' },
        { id: 's-2', directory: '/repo', createdAtMs: t0, parentId: 's-1' }
      ],
      panes: [{ paneKey: 'tab-1:pane-a', directory: '/repo' }],
      clients: [
        {
          paneKey: 'tab-1:pane-a',
          startedAtMs: t0 - 1_000,
          lastSeenAliveMs: t0 + 1_000,
          argv: ['opencode']
        }
      ],
      knownOwners: new Map()
    })

    expect(results.map((r) => r.sessionId).sort()).toEqual(['s-1', 's-2'])
    expect(results.every((r) => r.paneKey === 'tab-1:pane-a')).toBe(true)
  })

  it('matches descendant directories when a pane worktree root is POSIX /', () => {
    const t0 = 4_000_000
    const results = correlateOpenCodeSessionOwners({
      sessions: [{ id: 'root-dir-session', directory: '/repo/sub', createdAtMs: t0, parentId: null }],
      panes: [{ paneKey: 'tab-1:pane-root', directory: '/' }],
      clients: [
        {
          paneKey: 'tab-1:pane-root',
          startedAtMs: t0 - 1_000,
          lastSeenAliveMs: t0 + 1_000,
          argv: ['opencode']
        }
      ],
      knownOwners: new Map()
    })

    expect(results).toEqual([
      {
        sessionId: 'root-dir-session',
        paneKey: 'tab-1:pane-root',
        basis: 'single-pane-directory'
      }
    ])
  })
})
