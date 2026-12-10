import { describe, expect, it } from 'vitest'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import { restoreActiveTabIdByWorktree } from './workspace-terminal-active-tabs'

const terminalTab = (id: string, worktreeId: string): TerminalTab =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only id is read by legacy active-tab derivation.
  ({ id, worktreeId, ptyId: null, title: id }) as TerminalTab

describe('restoreActiveTabIdByWorktree', () => {
  it('reads only validWorktreeIds instead of enumerating all keys in activeTabIdByWorktree', () => {
    const raw: Record<string, string | null> = {}
    for (let i = 0; i < 4_000; i += 1) {
      raw[`repo::/wt-${i}`] = `tab-${i}`
    }
    raw['repo::/subsumed'] = 'tab-old'
    raw['repo::/null'] = null
    raw['repo::/invalid-tab'] = 'tab-missing'

    const validWorktreeIds = new Set([
      'repo::/wt-42',
      'repo::/subsumed',
      'repo::/null',
      'repo::/invalid-tab',
      'repo::/absent',
      'toString'
    ])
    const accessedKeys: string[] = []
    const guarded = new Proxy(raw, {
      ownKeys() {
        throw new Error(
          'restoreActiveTabIdByWorktree must not enumerate all activeTabIdByWorktree keys'
        )
      },
      get(target, prop, receiver) {
        if (typeof prop === 'string') {
          accessedKeys.push(prop)
          if (!validWorktreeIds.has(prop)) {
            throw new Error(`unexpected lookup outside validWorktreeIds: ${prop}`)
          }
        }
        return Reflect.get(target, prop, receiver)
      }
    })

    const result = restoreActiveTabIdByWorktree({
      session: { activeTabIdByWorktree: guarded },
      validWorktreeIds,
      validTabIds: new Set(['tab-42', 'tab-canonical']),
      canonicalTabIdBySubsumedTabId: new Map([['tab-old', 'tab-canonical']]),
      tabsByWorktree: {},
      activeWorktreeId: null,
      activeTabId: null
    })

    expect(result).toEqual({
      'repo::/wt-42': 'tab-42',
      'repo::/subsumed': 'tab-canonical'
    })
    expect(accessedKeys.every((key) => validWorktreeIds.has(key))).toBe(true)
  })

  it('derives active tabs from tabsByWorktree for legacy sessions lacking activeTabIdByWorktree', () => {
    const result = restoreActiveTabIdByWorktree({
      session: {},
      validWorktreeIds: new Set(['wt-a', 'wt-b']),
      validTabIds: new Set(['t-a1', 't-a2', 't-b1']),
      canonicalTabIdBySubsumedTabId: new Map(),
      tabsByWorktree: {
        'wt-a': [terminalTab('t-a1', 'wt-a'), terminalTab('t-a2', 'wt-a')],
        'wt-b': [terminalTab('t-b1', 'wt-b')]
      },
      activeWorktreeId: 'wt-a',
      activeTabId: 't-a2'
    })

    expect(result).toEqual({
      'wt-a': 't-a2',
      'wt-b': 't-b1'
    })
  })
})
