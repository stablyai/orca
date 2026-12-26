// @orca-isolated-worker
import { readFileSync } from 'node:fs'
import { setImmediate } from 'node:timers/promises'
import { Terminal } from '@xterm/xterm'
import { afterEach, expect, it, vi } from 'vitest'
import { primeTerminalLigaturesAddon } from '@/lib/pane-manager/terminal-rendering/terminal-ligatures-addon-loader'
import { syncPreviewTerminalLigatures } from './preview-terminal-ligatures'

afterEach(() => {
  vi.unstubAllGlobals()
})

async function createPreviewTerminal(windowKind: 'dashboard' | 'main', { redraw = false } = {}) {
  const bytes = readFileSync('docs/site/src/assets/fonts/Geist-Regular.ttf')
  const face = { family: 'Geist', blob: async () => new Blob([new Uint8Array(bytes)]) }
  vi.stubGlobal('window', {
    api: { ownership: { windowKind } },
    queryLocalFonts: async () => [face]
  })

  let join: ((text: string) => [number, number][]) | null = null
  const terminal = new Terminal({ fontFamily: 'Geist' })
  Object.defineProperty(terminal, 'element', { value: { isConnected: true, style: {} } })
  terminal.registerCharacterJoiner = (handler) => {
    join = handler
    return 1
  }
  terminal.deregisterCharacterJoiner = () => {
    join = null
    return true
  }
  let displayed: [number, number][] | undefined
  terminal.refresh = (start, end) => {
    if (redraw && start === 0 && end === terminal.rows - 1) {
      const current = join
      queueMicrotask(() => {
        if (current && current === join) {
          displayed = current('->')
        }
      })
    }
  }

  function setMode(terminalLigatures: 'from-font' | 'on' | 'off') {
    syncPreviewTerminalLigatures(terminal, { terminalLigatures, terminalFontFamily: 'Geist' })
  }

  setMode('from-font')
  await primeTerminalLigaturesAddon()
  return {
    displayed: () => displayed,
    join: (text: string) => join?.(text),
    setMode,
    dispose: () => {
      setMode('off')
      terminal.dispose()
    }
  }
}

it('keeps dashboard previews on standard ligatures even when Geist is available', async () => {
  const preview = await createPreviewTerminal('dashboard')
  try {
    expect(preview.join('->')).toEqual([[0, 2]])
    await setImmediate()
    expect(preview.join('->')).toEqual([[0, 2]])
  } finally {
    preview.dispose()
  }
})

it('replaces fallback ranges with the font rules and restores them in standard mode', async () => {
  const preview = await createPreviewTerminal('main', { redraw: true })
  try {
    expect(preview.join('->')).toEqual([[0, 2]])
    await setImmediate()
    expect(preview.displayed()).toEqual([])

    preview.setMode('on')
    expect(preview.join('->')).toEqual([[0, 2]])
    await setImmediate()
    expect(preview.join('->')).toEqual([[0, 2]])
  } finally {
    preview.dispose()
  }
})
