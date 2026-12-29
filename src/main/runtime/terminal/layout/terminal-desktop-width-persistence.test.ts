import { describe, expect, it, vi } from 'vitest'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { OrcaRuntimeService } from '../../orca-runtime'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'

const DESKTOP = { cols: 120, rows: 40 }
const PHONE = { cols: 48, rows: 24 }

function createRuntime(options?: { headless?: boolean }) {
  const sizes = new Map<string, { cols: number; rows: number }>()
  const store = options?.headless
    ? partialRuntimeStore({ getSettings: () => ({ mobileAutoRestoreFitMs: null }) })
    : undefined
  const rt = new OrcaRuntimeService(store)
  if (options?.headless) {
    rt.parts.window.graphAuthority.servesHeadless = true
  }
  rt.parts.ptyHost.setPtyController({
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => 'bash',
    resize: (id, cols, rows) => {
      sizes.set(id, { cols, rows })
      return true
    },
    getSize: (id) => sizes.get(id) ?? DESKTOP
  })
  const register = (ptyId: string, binding?: { tabId: string; leafId: string }) => {
    sizes.set(ptyId, DESKTOP)
    rt.parts.registry.registerPty(ptyId, 'wt-1', null, binding)
    rt.parts.views.recordRendererGeometry(ptyId, DESKTOP.cols, DESKTOP.rows)
  }
  return { rt, sizes, register }
}

describe('per-terminal Desktop width persistence', () => {
  it('keeps an explicit Desktop width pin across mobile input while still granting input floor', async () => {
    const { rt, sizes, register } = createRuntime()
    register('pty-1', { tabId: 'tab-1', leafId: '11111111-1111-4111-8111-111111111111' })
    try {
      await rt.parts.views.handleMobileSubscribe('pty-1', 'phone-1', PHONE)
      expect(sizes.get('pty-1')).toEqual(PHONE)

      rt.parts.views.setMobileDisplayMode('pty-1', 'desktop')
      await rt.parts.views.applyMobileDisplayMode('pty-1')
      expect(rt.parts.views.getMobileDisplayMode('pty-1')).toBe('desktop')
      expect(sizes.get('pty-1')).toEqual(DESKTOP)

      await rt.parts.views.terminalSizes.phoneFloor.takeFloor(
        'pty-1',
        'phone-1',
        { kind: 'desktop' },
        () => true
      )
      expect(rt.parts.views.getDriver('pty-1')).toEqual({ kind: 'mobile', clientId: 'phone-1' })
      expect(rt.parts.views.getMobileDisplayMode('pty-1')).toBe('desktop')
      expect(sizes.get('pty-1')).toEqual(DESKTOP)
    } finally {
      await rt.parts.exits.onPtyExit('pty-1', 0)
    }
  })

  it('still clears desktop-restore-hold to auto and phone-fits on mobile input', async () => {
    const { rt, sizes, register } = createRuntime()
    register('pty-hold')
    try {
      await rt.parts.views.handleMobileSubscribe('pty-hold', 'phone-1', PHONE)
      expect(await rt.parts.views.reclaimTerminalForDesktop('pty-hold')).toBe(true)
      expect(rt.parts.views.getMobileDisplayMode('pty-hold')).toBe('desktop')
      expect(sizes.get('pty-hold')).toEqual(DESKTOP)

      await rt.parts.views.terminalSizes.phoneFloor.takeFloor(
        'pty-hold',
        'phone-1',
        { kind: 'desktop' },
        () => true
      )
      expect(rt.parts.views.getMobileDisplayMode('pty-hold')).toBe('auto')
      expect(sizes.get('pty-hold')).toEqual(PHONE)
    } finally {
      await rt.parts.exits.onPtyExit('pty-hold', 0)
    }
  })

  it('keeps explicit Desktop width pins distinct from passive headless defaults', async () => {
    const { rt, sizes, register } = createRuntime({ headless: true })
    register('pty-passive')
    register('pty-pinned')
    try {
      await rt.parts.views.handleMobileSubscribe('pty-passive', 'phone-1', PHONE)
      await rt.parts.views.terminalSizes.phoneFloor.takeFloor(
        'pty-passive',
        'phone-1',
        { kind: 'idle' },
        () => true
      )
      expect(rt.parts.views.getMobileDisplayMode('pty-passive')).toBe('auto')
      expect(sizes.get('pty-passive')).toEqual(PHONE)

      await rt.parts.views.handleMobileSubscribe('pty-pinned', 'phone-1', PHONE)
      rt.parts.views.setMobileDisplayMode('pty-pinned', 'desktop')
      await rt.parts.views.applyMobileDisplayMode('pty-pinned')
      await rt.parts.views.terminalSizes.phoneFloor.takeFloor(
        'pty-pinned',
        'phone-1',
        { kind: 'idle' },
        () => true
      )
      expect(rt.parts.views.getMobileDisplayMode('pty-pinned')).toBe('desktop')
      expect(sizes.get('pty-pinned')).toEqual(DESKTOP)

      rt.parts.views.handleMobileUnsubscribe('pty-pinned', 'phone-1')
      await rt.parts.views.handleMobileSubscribe('pty-pinned', 'phone-1', PHONE)
      expect(rt.parts.views.getMobileDisplayMode('pty-pinned')).toBe('desktop')
      expect(sizes.get('pty-pinned')).toEqual(DESKTOP)

      expect(await rt.parts.views.reclaimTerminalForDesktop('pty-pinned')).toBe(true)
      await rt.parts.views.terminalSizes.phoneFloor.takeFloor(
        'pty-pinned',
        'phone-1',
        { kind: 'idle' },
        () => true
      )
      expect(rt.parts.views.getMobileDisplayMode('pty-pinned')).toBe('desktop')
      expect(sizes.get('pty-pinned')).toEqual(DESKTOP)
    } finally {
      await rt.parts.exits.onPtyExit('pty-passive', 0)
      await rt.parts.exits.onPtyExit('pty-pinned', 0)
    }
  })

  it('preserves pane Desktop width across respawn/sleep and clears it on permanent exit', async () => {
    vi.useFakeTimers()
    const tabId = 'tab-1'
    const leafId = '11111111-1111-4111-8111-111111111111'
    const binding = { tabId, leafId }
    let session: WorkspaceSessionState = {
      ...getDefaultWorkspaceSession(),
      tabsByWorktree: {
        'wt-1': [
          {
            id: tabId,
            ptyId: 'pty-old',
            worktreeId: 'wt-1',
            title: 'Shell',
            customTitle: null,
            color: null,
            sortOrder: 0,
            createdAt: 1
          }
        ]
      },
      terminalLayoutsByTabId: {
        [tabId]: {
          root: { type: 'leaf', leafId },
          activeLeafId: leafId,
          expandedLeafId: null,
          ptyIdsByLeafId: { [leafId]: 'pty-old' }
        }
      }
    }
    const bindPane = (ptyId: string) => {
      const tab = session.tabsByWorktree['wt-1']![0]!
      const layout = session.terminalLayoutsByTabId[tabId]!
      session = {
        ...session,
        tabsByWorktree: { 'wt-1': [{ ...tab, ptyId }] },
        terminalLayoutsByTabId: {
          [tabId]: { ...layout, ptyIdsByLeafId: { [leafId]: ptyId } }
        }
      }
    }
    const rt = new OrcaRuntimeService(
      partialRuntimeStore({
        getSettings: () => ({ mobileAutoRestoreFitMs: null }),
        getWorkspaceSession: () => session,
        getWorkspaceSessionHostIds: () => ['local'],
        getAllWorkspaceSessionPartitionIds: () => ['local']
      })
    )
    const sizes = new Map<string, { cols: number; rows: number }>()
    rt.parts.ptyHost.setPtyController({
      write: () => true,
      kill: () => true,
      getForegroundProcess: async () => 'bash',
      resize: (id, cols, rows) => {
        sizes.set(id, { cols, rows })
        return true
      },
      getSize: (id) => sizes.get(id) ?? DESKTOP
    })
    const register = (ptyId: string) => {
      bindPane(ptyId)
      sizes.set(ptyId, DESKTOP)
      rt.parts.registry.registerPty(ptyId, 'wt-1', null, binding)
      rt.parts.views.recordRendererGeometry(ptyId, DESKTOP.cols, DESKTOP.rows)
    }
    register('pty-old')
    try {
      rt.parts.views.setMobileDisplayMode('pty-old', 'desktop')
      await rt.parts.exits.onPtyExit('pty-old', 0, undefined, { paneRespawning: true })

      register('pty-new')
      expect(rt.parts.views.getMobileDisplayMode('pty-new')).toBe('desktop')

      await rt.parts.exits.onPtyExit('pty-new', 0)
      register('pty-reused')
      expect(rt.parts.views.getMobileDisplayMode('pty-reused')).toBe('auto')
    } finally {
      await rt.parts.exits.onPtyExit('pty-reused', 0)
      vi.useRealTimers()
    }
  })

  it('keeps the pane Desktop width pin when a predecessor PTY exits after a successor took the pane', async () => {
    vi.useFakeTimers()
    const tabId = 'tab-1'
    const leafId = '11111111-1111-4111-8111-111111111111'
    const binding = { tabId, leafId }
    let session: WorkspaceSessionState = {
      ...getDefaultWorkspaceSession(),
      tabsByWorktree: {
        'wt-1': [
          {
            id: tabId,
            ptyId: 'pty-old',
            worktreeId: 'wt-1',
            title: 'Shell',
            customTitle: null,
            color: null,
            sortOrder: 0,
            createdAt: 1
          }
        ]
      },
      terminalLayoutsByTabId: {
        [tabId]: {
          root: { type: 'leaf', leafId },
          activeLeafId: leafId,
          expandedLeafId: null,
          ptyIdsByLeafId: { [leafId]: 'pty-old' }
        }
      }
    }
    const rt = new OrcaRuntimeService(
      partialRuntimeStore({
        getSettings: () => ({ mobileAutoRestoreFitMs: null }),
        getWorkspaceSession: () => session,
        getWorkspaceSessionHostIds: () => ['local'],
        getAllWorkspaceSessionPartitionIds: () => ['local']
      })
    )
    const sizes = new Map<string, { cols: number; rows: number }>()
    rt.parts.ptyHost.setPtyController({
      write: () => true,
      kill: () => true,
      getForegroundProcess: async () => 'bash',
      resize: (id, cols, rows) => {
        sizes.set(id, { cols, rows })
        return true
      },
      getSize: (id) => sizes.get(id) ?? DESKTOP
    })
    const bindAndRegister = (ptyId: string) => {
      const tab = session.tabsByWorktree['wt-1']![0]!
      const layout = session.terminalLayoutsByTabId[tabId]!
      session = {
        ...session,
        tabsByWorktree: { 'wt-1': [{ ...tab, ptyId }] },
        terminalLayoutsByTabId: {
          [tabId]: { ...layout, ptyIdsByLeafId: { [leafId]: ptyId } }
        }
      }
      sizes.set(ptyId, DESKTOP)
      rt.parts.registry.registerPty(ptyId, 'wt-1', null, binding)
      rt.parts.views.recordRendererGeometry(ptyId, DESKTOP.cols, DESKTOP.rows)
    }
    bindAndRegister('pty-old')
    try {
      rt.parts.views.setMobileDisplayMode('pty-old', 'desktop')
      bindAndRegister('pty-new')
      // Permanent exit of the predecessor must not clear the successor's pane pin.
      await rt.parts.exits.onPtyExit('pty-old', 0)
      expect(rt.parts.views.getMobileDisplayMode('pty-new')).toBe('desktop')

      await rt.parts.exits.onPtyExit('pty-new', 0, undefined, { paneRespawning: true })
      bindAndRegister('pty-respawned')
      expect(rt.parts.views.getMobileDisplayMode('pty-respawned')).toBe('desktop')
    } finally {
      await rt.parts.exits.onPtyExit('pty-respawned', 0)
      vi.useRealTimers()
    }
  })
})
