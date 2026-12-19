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

function createPreviewTerminal(): {
  terminal: Terminal
  getJoin: () => ((text: string) => [number, number][]) | null
  wasRefreshed: () => boolean
  resetRefreshed: () => void
} {
  let join: ((text: string) => [number, number][]) | null = null
  let refreshed = false
  const terminal = new Terminal({ fontFamily: 'Geist' })
  Object.defineProperty(terminal, 'element', { value: { isConnected: true, style: {} } })
  terminal.registerCharacterJoiner = (handler) => {
    join = handler
    return 1
  }
  terminal.deregisterCharacterJoiner = () => true
  terminal.refresh = () => {
    refreshed = true
  }
  return {
    terminal,
    getJoin: () => join,
    wasRefreshed: () => refreshed,
    resetRefreshed: () => {
      refreshed = false
    }
  }
}

it('falls back to standard ligatures without local font discovery when font GSUB is unsupported', async () => {
  let queryLocalFontsCalls = 0
  let navigatorFontsCalls = 0
  vi.stubGlobal('navigator', {
    fonts: {
      query: async () => {
        navigatorFontsCalls++
        return []
      }
    },
    permissions: {}
  })
  vi.stubGlobal('window', {
    api: { ownership: { windowKind: 'dashboard' } },
    queryLocalFonts: async () => {
      queryLocalFontsCalls++
      return []
    }
  })

  const preview = createPreviewTerminal()
  try {
    syncPreviewTerminalLigatures(preview.terminal, {
      terminalLigatures: 'from-font',
      terminalFontFamily: 'Geist'
    })
    await primeTerminalLigaturesAddon()
    await setImmediate()

    const join = preview.getJoin()
    if (!join) {
      throw new Error('Expected ligatures character joiner to be registered')
    }
    expect(join('=>')).toEqual([[0, 2]])
    await setImmediate()
    expect(queryLocalFontsCalls).toBe(0)
    expect(navigatorFontsCalls).toBe(0)
  } finally {
    syncPreviewTerminalLigatures(preview.terminal, {
      terminalLigatures: 'off',
      terminalFontFamily: 'Geist'
    })
    preview.terminal.dispose()
  }
})

it('uses local font discovery for From font when font GSUB is supported in normal previews', async () => {
  let queryLocalFontsCalls = 0
  vi.stubGlobal('navigator', { fonts: { query: async () => [] }, permissions: {} })
  vi.stubGlobal('window', {
    queryLocalFonts: async () => {
      queryLocalFontsCalls++
      const bytes = readFileSync('docs/site/src/assets/fonts/Geist-Regular.ttf')
      return [{ family: 'Geist', blob: async () => new Blob([new Uint8Array(bytes)]) }]
    }
  })

  const preview = createPreviewTerminal()
  try {
    syncPreviewTerminalLigatures(preview.terminal, {
      terminalLigatures: 'from-font',
      terminalFontFamily: 'Geist'
    })
    await primeTerminalLigaturesAddon()
    await setImmediate()

    const join = preview.getJoin()
    if (!join) {
      throw new Error('Expected ligatures character joiner to be registered')
    }
    preview.resetRefreshed()
    join('abc')
    await setImmediate()
    expect(queryLocalFontsCalls).toBe(1)
    expect(preview.wasRefreshed()).toBe(true)
  } finally {
    syncPreviewTerminalLigatures(preview.terminal, {
      terminalLigatures: 'off',
      terminalFontFamily: 'Geist'
    })
    preview.terminal.dispose()
  }
})
