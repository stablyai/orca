import { describe, expect, it } from 'vitest'
import { terminalTextUnzoom, unzoomTerminalText } from './terminal-text-unzoom'

describe('terminalTextUnzoom', () => {
  it('divides the text zoom out of font-size and line-height', () => {
    const unzoom = terminalTextUnzoom(13, 15, 1.3)
    expect(unzoom.zoom).toBe(1)
    expect(unzoom.fontSize).toBeCloseTo(10, 9)
    expect(unzoom.lineHeight).toBeCloseTo(11.538461538, 6)
  })

  it('keeps the font at the WebView minimum and zooms out the rest', () => {
    // 13px at 200% would need 6.5px, which Blink raises to 8px before zooming.
    const unzoom = terminalTextUnzoom(13, 15, 2)
    expect(unzoom.fontSize).toBe(8)
    expect(unzoom.zoom).toBeCloseTo(0.8125, 9)
    expect(unzoom.lineHeight).toBeCloseTo(9.230769231, 6)
  })
})

function createStubTerminal() {
  const renderListeners: (() => void)[] = []
  const properties = new Map<string, string>()
  const classes = new Set<string>()
  const cell = { height: 15, width: 8 }
  const term = {
    options: { fontSize: 13 },
    _core: { _renderService: { dimensions: { css: { cell } } } },
    element: {
      style: {
        setProperty: (name: string, value: string | null) => properties.set(name, `${value}`)
      },
      classList: { add: (...tokens: string[]) => tokens.forEach((token) => classes.add(token)) }
    },
    onRender: (listener: () => void) => {
      renderListeners.push(listener)
      return { dispose: () => {} }
    }
  }
  const render = () => renderListeners.forEach((listener) => listener())
  return { term, cell, properties, classes, renderListeners, render }
}

describe('unzoomTerminalText', () => {
  it('installs nothing when the page has no text zoom', () => {
    const stub = createStubTerminal()
    expect(unzoomTerminalText(stub.term, 1)).toBe(stub.term)
    expect(stub.renderListeners).toHaveLength(0)
  })

  it('applies the unzoomed sizes on the first render and again after a font change', () => {
    const stub = createStubTerminal()
    unzoomTerminalText(stub.term, 1.3)
    expect(stub.classes.size).toBe(0)

    stub.render()
    expect([...stub.classes]).toEqual(['orca-text-unzoomed'])
    expect(stub.properties.get('--orca-unzoomed-font-size')).toBe('10px')
    expect(stub.properties.get('--orca-unzoomed-zoom')).toBe('1')

    stub.term.options.fontSize = 26
    stub.cell.height = 30
    stub.render()
    expect(stub.properties.get('--orca-unzoomed-font-size')).toBe('20px')
  })
})
