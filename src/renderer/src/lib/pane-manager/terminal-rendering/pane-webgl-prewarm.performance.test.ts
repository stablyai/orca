// @vitest-environment happy-dom
import { Terminal } from '@xterm/xterm'
import { afterEach, expect, it, vi } from 'vitest'
import type { ManagedPaneInternal } from '../pane-manager-types'
import {
  finishHiddenPanePrewarm,
  setPaneGpuRenderingState,
  suspendPaneManagerRendering
} from './pane-rendering-control'
import { createWorktreePanePrewarm } from './pane-webgl-prewarm'
import { primeTerminalWebglAddon } from './terminal-webgl-addon-loader'
import { releaseHiddenWebglRetention, type PrewarmManager } from './terminal-webgl-hidden-retention'

vi.mock('@xterm/addon-webgl', () => ({
  WebglAddon: class {
    activate(): void {}
    dispose(): void {}
    onContextLoss(): void {}
    onAddTextureAtlasCanvas(): void {}
    onChangeTextureAtlas(): void {}
  }
}))

const panes: ManagedPaneInternal[] = []
function createPane(retained = false): ManagedPaneInternal {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only GPU and terminal fields are used by retention.
  const pane = {
    id: panes.length,
    terminal: new Terminal({ allowProposedApi: true }),
    gpuRenderingEnabled: true,
    terminalGpuAcceleration: 'on',
    webglAttachmentDeferred: true,
    webglAddon: retained ? { dispose() {} } : null
  } as unknown as ManagedPaneInternal
  panes.push(pane)
  return pane
}

function group(members: ManagedPaneInternal[]): PrewarmManager {
  return {
    getActivePane: () => members.at(-1) ?? null,
    forEachInternalPane: (visit) => {
      members.forEach(visit)
      return false
    }
  }
}

afterEach(() => {
  for (const pane of panes.splice(0)) {
    releaseHiddenWebglRetention(pane)
    pane.terminal.dispose()
  }
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('gives the last spare slot to the focused split then passes failed slots on without promoting its real LRU entry', async () => {
  vi.stubGlobal('navigator', { userAgent: 'Linux' })
  await primeTerminalWebglAddon()
  const split = [createPane(true), createPane(), createPane()]
  const focused = group(split)
  const other = createPane()
  const unfocused = group([other])
  const recent = Array.from({ length: 6 }, () => createPane(true))
  const retain = (pane: ManagedPaneInternal) =>
    suspendPaneManagerRendering(pane, () => [pane], true, 'tab')
  suspendPaneManagerRendering(focused, () => split, true, 'full')
  recent.slice(0, 4).forEach(retain)
  const schedule = createWorktreePanePrewarm('focused')
  const warm = async (): Promise<void> => {
    const stopOther = schedule('other', unfocused)
    const stopFocused = schedule('focused', focused)
    await Promise.resolve()
    stopOther()
    stopFocused()
  }
  try {
    await warm()
    expect([...split, other].map((pane) => Boolean(pane.webglAddon))).toEqual([
      true,
      false,
      true,
      false
    ])
    finishHiddenPanePrewarm(focused, false)
    expect(split.map((pane) => Boolean(pane.webglAddon))).toEqual([true, false, false])

    vi.useFakeTimers({ toFake: ['Date'], now: 100_000 })
    split[2].webglDisabledAfterContextLoss = true
    split[2].webglContextLossTimestamps = [97_000, 98_000, 99_000]
    await warm()
    expect(other.webglAddon).not.toBeNull()
    expect(split[2].webglAttachmentDeferred).toBe(true)
    finishHiddenPanePrewarm(unfocused, false)

    other.terminal.loadAddon = () => {
      throw new Error('context unavailable')
    }
    await warm()
    expect(split[1].webglAddon).not.toBeNull()
    expect(other.webglAttachmentDeferred).toBe(true)
    finishHiddenPanePrewarm(focused, false)
    retain(recent[4])
    await warm()
    expect(split.every((pane) => pane.webglAttachmentDeferred)).toBe(true)
    retain(recent[5])
    expect(split[0].webglAddon).toBeNull()
    expect(recent.every((pane) => pane.webglAddon)).toBe(true)
  } finally {
    releaseHiddenWebglRetention(focused)
    releaseHiddenWebglRetention(unfocused)
  }
})

// #70472: a title change must not let a hidden pane reuse a slot granted to another tab.
it('holds the last spare for late focus and requires a new reservation after a policy change', async () => {
  vi.stubGlobal('navigator', { userAgent: 'Macintosh', platform: 'MacIntel', maxTouchPoints: 5 })
  await primeTerminalWebglAddon()
  const recent = Array.from({ length: 4 }, () => createPane(true))
  const retain = (pane: ManagedPaneInternal) =>
    suspendPaneManagerRendering(pane, () => [pane], true, 'tab')
  recent.slice(0, 3).forEach(retain)
  const other = createPane()
  const focused = createPane()
  focused.terminalGpuAcceleration = 'auto'
  const activeGroup = group([focused])
  const otherGroup = group([other])
  const schedule = createWorktreePanePrewarm('focused')
  const stopOther = schedule('other', otherGroup)
  await Promise.resolve()
  const competing = group([createPane()])
  const stopCompeting = createWorktreePanePrewarm('neighbor')('neighbor', competing)
  await Promise.resolve()
  let stopFocused = schedule('focused', activeGroup)
  try {
    await Promise.resolve()
    expect(other.webglAddon).toBeNull()
    expect(focused.webglAddon).not.toBeNull()
    const members = new Map([[focused.id, focused]])
    setPaneGpuRenderingState(members, focused.id, false)
    retain(recent[3])
    setPaneGpuRenderingState(members, focused.id, true)
    expect(focused.webglAddon).toBeNull()
    expect(recent.every((pane) => pane.webglAddon)).toBe(true)

    releaseHiddenWebglRetention(recent[3])
    stopFocused()
    stopFocused = schedule('focused', activeGroup)
    await Promise.resolve()
    expect(focused.webglAddon).not.toBeNull()
    releaseHiddenWebglRetention(activeGroup)
    finishHiddenPanePrewarm(activeGroup, false)
    expect(focused.webglAddon).toBeNull()
  } finally {
    stopOther()
    stopFocused()
    stopCompeting()
    releaseHiddenWebglRetention(competing)
    releaseHiddenWebglRetention(activeGroup)
    releaseHiddenWebglRetention(otherGroup)
  }
})

// #70472: an explicit hover reuses a speculative slot across dwells and yields it to real tabs.
it('reuses a hovered renderer at the hidden context cap without displacing real tabs for a neighbor', async () => {
  vi.stubGlobal('navigator', { userAgent: 'Linux' })
  await primeTerminalWebglAddon()
  const tabs = Array.from({ length: 6 }, () => createPane(true))
  const retain = (pane: ManagedPaneInternal) =>
    suspendPaneManagerRendering(pane, () => [pane], true, 'tab')
  tabs.slice(0, 5).forEach(retain)
  const neighbor = createPane()
  const target = createPane()
  const neighborGroup = group([neighbor])
  const focused = group([target])
  const schedule = createWorktreePanePrewarm('focused', {
    targetTabIds: new Set(['focused']),
    isHovered: () => true,
    onFocusedReady() {}
  })
  try {
    const stop = createWorktreePanePrewarm('neighbor')('neighbor', neighborGroup)
    await Promise.resolve()
    stop()
    finishHiddenPanePrewarm(neighborGroup, true)
    expect(neighbor.webglAddon).not.toBeNull()
    const hover = async (): Promise<void> => {
      const cancel = schedule('focused', focused)
      await Promise.resolve()
      cancel()
    }
    await hover()
    const warmed = target.webglAddon
    expect(warmed).not.toBeNull()
    expect(neighbor.webglAddon).toBeNull()
    finishHiddenPanePrewarm(focused, false)
    await hover()
    expect(target.webglAddon).toBe(warmed)
    finishHiddenPanePrewarm(focused, false)
    retain(tabs[5])
    expect(target.webglAddon).toBeNull()
    expect(tabs.every((pane) => pane.webglAddon)).toBe(true)
  } finally {
    releaseHiddenWebglRetention(focused)
    releaseHiddenWebglRetention(neighborGroup)
  }
})
