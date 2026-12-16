import { readFileSync } from 'node:fs'
import { setImmediate } from 'node:timers/promises'
import { Terminal } from '@xterm/xterm'
import { afterEach, expect, it, vi } from 'vitest'
import { TerminalLigaturesAddon } from './terminal-ligatures-addon'

afterEach(() => {
  vi.unstubAllGlobals()
})

it('loads a font after an earlier pane lacked activation for local font discovery', async () => {
  let activated = false
  vi.stubGlobal('navigator', { fonts: { query: async () => [] }, permissions: {} })
  vi.stubGlobal('window', {
    async queryLocalFonts() {
      if (!activated) {
        throw new DOMException('User activation required', 'SecurityError')
      }
      const bytes = readFileSync('docs/site/src/assets/fonts/Geist-Regular.ttf')
      return [{ family: 'Geist', blob: async () => new Blob([new Uint8Array(bytes)]) }]
    }
  })

  async function renderPane(): Promise<boolean> {
    let refreshed = false
    let join!: (text: string) => [number, number][]
    const addon = new TerminalLigaturesAddon({ useFontGsub: true })
    const terminal = new Terminal({ fontFamily: 'Geist' })
    Object.defineProperty(terminal, 'element', { value: { style: {} } })
    terminal.registerCharacterJoiner = (handler) => {
      join = handler
      return 1
    }
    terminal.deregisterCharacterJoiner = () => true
    terminal.refresh = () => {
      refreshed = true
    }
    addon.activate(terminal)
    try {
      join('abc')
      await setImmediate()
      return refreshed
    } finally {
      addon.dispose()
      terminal.dispose()
    }
  }

  expect(await renderPane()).toBe(false)
  activated = true
  expect(await renderPane()).toBe(true)
})
