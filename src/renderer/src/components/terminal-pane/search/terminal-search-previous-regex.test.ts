// @vitest-environment happy-dom

import { SearchAddon } from '@xterm/addon-search'
import { Terminal } from '@xterm/xterm'
import { afterEach, describe, expect, it, vi } from 'vitest'

async function terminalShowing(line: string): Promise<{ terminal: Terminal; search: SearchAddon }> {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => {
    const context: CanvasRenderingContext2D = Object.create(null)
    context.measureText = () => Object.assign(Object.create(null), { width: 10 })
    return context
  })
  const container = document.createElement('div')
  document.body.appendChild(container)
  const terminal = new Terminal()
  terminal.open(container)
  const search = new SearchAddon()
  terminal.loadAddon(search)
  await new Promise<void>((resolve) => terminal.write(line, resolve))
  return { terminal, search }
}

describe('terminal Find previous with a regex', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    document.body.replaceChildren()
  })

  it('does not let $ match where the selection starts', async () => {
    const { terminal, search } = await terminalShowing('banana')
    search.findNext('na$', { regex: true })
    expect(terminal.getSelectionPosition()?.start.x).toBe(4)

    search.findPrevious('na$', { regex: true })

    expect(terminal.getSelectionPosition()?.start.x).toBe(4)
    terminal.dispose()
  })

  it('lets a lookahead read past the selection', async () => {
    const { terminal, search } = await terminalShowing('ERR a ERR b timeout')
    search.findNext('ERR(?=.*timeout)', { regex: true })
    search.findNext('ERR(?=.*timeout)', { regex: true })
    expect(terminal.getSelectionPosition()?.start.x).toBe(6)

    search.findPrevious('ERR(?=.*timeout)', { regex: true })

    expect(terminal.getSelectionPosition()?.start.x).toBe(0)
    terminal.dispose()
  })
})
