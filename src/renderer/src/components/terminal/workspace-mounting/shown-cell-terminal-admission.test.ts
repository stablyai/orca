import { expect, it } from 'vitest'
import { admitShownCellTerminals } from './shown-cell-terminal-admission'

function admit(restrictions: Map<string, ReadonlySet<string>>): void {
  admitShownCellTerminals({
    worktreeId: 'b',
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a mounted cell reads only unifiedTabsByWorktree
    storeState: { unifiedTabsByWorktree: {} } as never,
    terminalTabsOf: {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: admission reads tab ids only
      b: [{ id: 'requested' }, { id: 'visible' }, { id: 'hidden' }] as never
    },
    splitGroupsOf: {},
    rememberedTabOf: { b: 'visible' },
    activityTerminalPortals: [],
    pendingStartupByTabId: {},
    pairedRuntimeParkingEnvironmentIds: undefined,
    parkingEnabled: false,
    mountedWorktreeIds: new Set(['b']),
    restrictions,
    deferredMountTabIdsByWorktree: new Map()
  })
}

it('admits a shown cell’s visible tab after a targeted background mount', () => {
  // A background terminal request mounted B with only its own tab allowed.
  const restrictions = new Map<string, ReadonlySet<string>>([['b', new Set(['requested'])]])
  admit(restrictions)
  expect([...(restrictions.get('b') ?? [])].sort()).toEqual(['requested', 'visible'])
})

it('leaves an unrestricted mount unrestricted', () => {
  const restrictions = new Map<string, ReadonlySet<string>>()
  admit(restrictions)
  expect(restrictions.has('b')).toBe(false)
})

it('admits a deferred cell’s hidden bound tab once parking is off, keeping unbound restored tabs waiting', () => {
  const restrictions = new Map<string, ReadonlySet<string>>([['b', new Set(['visible'])]])
  const deferred = new Map<string, ReadonlySet<string>>([['b', new Set(['bound', 'cold'])]])
  admitShownCellTerminals({
    worktreeId: 'b',
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: admission reads these maps only
    storeState: {
      unifiedTabsByWorktree: {},
      ptyIdsByTabId: {},
      terminalLayoutsByTabId: {},
      pendingStartupByTabId: {}
    } as never,
    terminalTabsOf: {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the tab fields the unbound check reads
      b: [
        { id: 'visible' },
        { id: 'bound' },
        { id: 'cold', restoredFromSession: true, ptyId: null }
      ] as never
    },
    splitGroupsOf: {},
    rememberedTabOf: { b: 'visible' },
    activityTerminalPortals: [],
    pendingStartupByTabId: {},
    pairedRuntimeParkingEnvironmentIds: undefined,
    parkingEnabled: false,
    mountedWorktreeIds: new Set(['b']),
    restrictions,
    deferredMountTabIdsByWorktree: deferred
  })
  expect([...(restrictions.get('b') ?? [])].sort()).toEqual(['bound', 'visible'])
})
