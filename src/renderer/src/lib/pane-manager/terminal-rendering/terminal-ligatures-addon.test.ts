import { readFileSync } from 'node:fs'
import { setImmediate } from 'node:timers/promises'
import { Terminal } from '@xterm/xterm'
import { afterEach, expect, it, vi } from 'vitest'
import { TerminalLigaturesAddon } from './terminal-ligatures-addon'

const disposers = new Set<() => void>()

afterEach(() => {
  for (const dispose of disposers) {
    dispose()
  }
  vi.unstubAllGlobals()
})

function fontFace() {
  const bytes = readFileSync('docs/site/src/assets/fonts/Geist-Regular.ttf')
  const data = new Blob([new Uint8Array(bytes)])
  return { family: 'Geist', blob: vi.fn(async () => data) }
}

function renderPane(useFontGsub = true, fontFamily = 'Geist') {
  let join!: (text: string) => [number, number][]
  const addon = new TerminalLigaturesAddon({ useFontGsub })
  const terminal = new Terminal({ fontFamily })
  Object.defineProperty(terminal, 'element', { value: { style: {} } })
  terminal.registerCharacterJoiner = (handler) => {
    join = handler
    return 1
  }
  terminal.deregisterCharacterJoiner = () => true
  const refresh = vi.fn()
  terminal.refresh = refresh
  addon.activate(terminal)
  const dispose = () => {
    disposers.delete(dispose)
    addon.dispose()
    terminal.dispose()
  }
  disposers.add(dispose)
  const initial = join('->')
  return { refresh, dispose, join, initial }
}

it('recovers the first pane when a later pane gets local font access', async () => {
  const face = fontFace()
  const queryLocalFonts = vi
    .fn()
    .mockRejectedValueOnce(new DOMException('Activation required', 'SecurityError'))
    .mockResolvedValue([face])
  vi.stubGlobal('window', { queryLocalFonts })
  const first = renderPane()
  await setImmediate()
  expect(first.refresh).not.toHaveBeenCalled()
  const second = renderPane()
  await setImmediate()
  expect(first.refresh).toHaveBeenCalledOnce()
  expect(second.refresh).toHaveBeenCalledOnce()
  expect(face.blob).toHaveBeenCalledOnce()
  expect(first.initial).toEqual([[0, 2]])
  expect(first.join('->')).toEqual([])
  expect(second.join('->')).toEqual([])
})

it('shares a font read across concurrent and later panes, releasing it after the last pane', async () => {
  const face = fontFace()
  const queryLocalFonts = vi.fn(async () => [face])
  vi.stubGlobal('window', { queryLocalFonts })
  const first = renderPane()
  const second = renderPane()
  first.dispose()
  await setImmediate()
  const third = renderPane()
  await setImmediate()
  expect(queryLocalFonts).toHaveBeenCalledOnce()
  expect(face.blob).toHaveBeenCalledOnce()
  expect(first.refresh).not.toHaveBeenCalled()
  expect(second.refresh).toHaveBeenCalledOnce()
  expect(third.join('->')).toEqual(second.join('->'))
  second.dispose()
  third.dispose()
  renderPane()
  await setImmediate()
  expect(face.blob).toHaveBeenCalledTimes(2)
})

it('does not read or retain a discovered face after disposal', async () => {
  const face = fontFace()
  const queryLocalFonts = vi.fn(async () => [face])
  vi.stubGlobal('window', { queryLocalFonts })
  const first = renderPane()
  first.dispose()
  await setImmediate()
  expect(face.blob).not.toHaveBeenCalled()
  expect(first.refresh).not.toHaveBeenCalled()
  renderPane()
  await setImmediate()
  expect(queryLocalFonts).toHaveBeenCalledTimes(2)
})

it('stops before decoding an abandoned blob', async () => {
  const face = fontFace()
  const blob = new Blob()
  const read = vi.spyOn(blob, 'arrayBuffer')
  const pending = Promise.withResolvers<Blob>()
  face.blob.mockReturnValue(pending.promise)
  vi.stubGlobal('window', { queryLocalFonts: async () => [face] })
  const pane = renderPane()
  await setImmediate()
  expect(face.blob).toHaveBeenCalledOnce()
  pane.dispose()
  pending.resolve(blob)
  await setImmediate()
  expect(read).not.toHaveBeenCalled()
  expect(pane.refresh).not.toHaveBeenCalled()
})

it('never queries local fonts in fallback mode', () => {
  const queryLocalFonts = vi.fn()
  vi.stubGlobal('window', { queryLocalFonts })
  expect(renderPane(false).initial).toEqual([[0, 2]])
  expect(queryLocalFonts).not.toHaveBeenCalled()
})

it('isolates incomplete CSS families from other panes sharing the discovery', async () => {
  const face = fontFace()
  vi.stubGlobal('window', { queryLocalFonts: async () => [face] })
  const invalid = renderPane(true, '"unfinished')
  const valid = renderPane()
  await setImmediate()
  expect(invalid.refresh).not.toHaveBeenCalled()
  expect(valid.refresh).toHaveBeenCalledOnce()
  expect(valid.join('->')).not.toEqual(valid.initial)
})

it('does not let a disposed request supply the next pane with stale data', async () => {
  const stale = fontFace()
  const fresh = fontFace()
  const old = Promise.withResolvers<ReturnType<typeof fontFace>[]>()
  const queryLocalFonts = vi.fn().mockReturnValueOnce(old.promise).mockResolvedValue([fresh])
  vi.stubGlobal('window', { queryLocalFonts })
  renderPane().dispose()
  const next = renderPane()
  old.resolve([stale])
  await setImmediate()
  expect(stale.blob).not.toHaveBeenCalled()
  expect(fresh.blob).toHaveBeenCalledOnce()
  expect(next.refresh).toHaveBeenCalledOnce()
})
