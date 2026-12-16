// @vitest-environment happy-dom
import { Terminal } from '@xterm/xterm'
import { afterEach, expect, it, vi } from 'vitest'
import type { ManagedPaneInternal } from '../pane-manager-types'
import { finishHiddenPanePrewarm, suspendPaneManagerRendering } from './pane-rendering-control'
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
