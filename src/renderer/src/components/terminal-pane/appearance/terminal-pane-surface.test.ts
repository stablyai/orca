import { describe, expect, it } from 'vitest'
import {
  publishTerminalPaneSurface,
  TERMINAL_PANE_SCHEME_ATTRIBUTE,
  TERMINAL_PANE_SURFACE_TOKEN,
  terminalPaneSurfaceScheme
} from './terminal-pane-surface'

function fakeRoot(): Parameters<typeof publishTerminalPaneSurface>[1] & {
  props: Map<string, string>
  attrs: Map<string, string>
} {
  const props = new Map<string, string>()
  const attrs = new Map<string, string>()
  return {
    props,
    attrs,
    style: {
      getPropertyValue: (name: string) => props.get(name) ?? '',
      setProperty: (name: string, value: string) => void props.set(name, value),
      removeProperty: (name: string) => {
        const previous = props.get(name) ?? ''
        props.delete(name)
        return previous
      }
    },
    getAttribute: (name: string) => attrs.get(name) ?? null,
    setAttribute: (name: string, value: string) => void attrs.set(name, value),
    removeAttribute: (name: string) => void attrs.delete(name)
  }
}

describe('terminalPaneSurfaceScheme', () => {
  it('classifies clearly dark and clearly light opaque backgrounds', () => {
    expect(terminalPaneSurfaceScheme('#000000')).toBe('dark')
    expect(terminalPaneSurfaceScheme('#1e1e1e')).toBe('dark')
    expect(terminalPaneSurfaceScheme('rgba(30, 30, 30, 1)')).toBe('dark')
    expect(terminalPaneSurfaceScheme('rgb(0, 0, 0)')).toBe('dark')
    expect(terminalPaneSurfaceScheme('#ffffff')).toBe('light')
    expect(terminalPaneSurfaceScheme('#fff')).toBe('light')
    expect(terminalPaneSurfaceScheme('rgba(255, 255, 255, 1.0)')).toBe('light')
  })

  it('rejects mid tones, where app tab labels could lose contrast', () => {
    expect(terminalPaneSurfaceScheme('#808080')).toBeNull()
    expect(terminalPaneSurfaceScheme('#586e75')).toBeNull()
    expect(terminalPaneSurfaceScheme('rgba(128, 128, 128, 1)')).toBeNull()
  })

  it('rejects translucent and invalid backgrounds', () => {
    expect(terminalPaneSurfaceScheme('rgba(0, 0, 0, 0.8)')).toBeNull()
    expect(terminalPaneSurfaceScheme('rgba(0, 0, 0, 0.99)')).toBeNull()
    expect(terminalPaneSurfaceScheme('rgba(256, 0, 0, 1)')).toBeNull()
    expect(terminalPaneSurfaceScheme('#00000080')).toBeNull()
    expect(terminalPaneSurfaceScheme('000000')).toBeNull()
    expect(terminalPaneSurfaceScheme('')).toBeNull()
  })
})

describe('publishTerminalPaneSurface', () => {
  it('publishes the surface and its scheme, then clears both for an unusable background', () => {
    const root = fakeRoot()
    publishTerminalPaneSurface('#101010', root)
    expect(root.props.get(TERMINAL_PANE_SURFACE_TOKEN)).toBe('#101010')
    expect(root.attrs.get(TERMINAL_PANE_SCHEME_ATTRIBUTE)).toBe('dark')

    publishTerminalPaneSurface('rgba(16, 16, 16, 0.5)', root)
    expect(root.props.has(TERMINAL_PANE_SURFACE_TOKEN)).toBe(false)
    expect(root.attrs.has(TERMINAL_PANE_SCHEME_ATTRIBUTE)).toBe(false)
  })

  it('publishes an alpha-1 rgba background and clears when opacity drops below 1', () => {
    const root = fakeRoot()
    publishTerminalPaneSurface('rgba(16, 16, 16, 1)', root)
    expect(root.props.get(TERMINAL_PANE_SURFACE_TOKEN)).toBe('rgba(16, 16, 16, 1)')
    expect(root.attrs.get(TERMINAL_PANE_SCHEME_ATTRIBUTE)).toBe('dark')

    publishTerminalPaneSurface('rgba(16, 16, 16, 0.9)', root)
    expect(root.props.has(TERMINAL_PANE_SURFACE_TOKEN)).toBe(false)
    expect(root.attrs.has(TERMINAL_PANE_SCHEME_ATTRIBUTE)).toBe(false)
  })

  it('switches scheme when the terminal theme changes', () => {
    const root = fakeRoot()
    publishTerminalPaneSurface('#000000', root)
    publishTerminalPaneSurface('#fafafa', root)
    expect(root.props.get(TERMINAL_PANE_SURFACE_TOKEN)).toBe('#fafafa')
    expect(root.attrs.get(TERMINAL_PANE_SCHEME_ATTRIBUTE)).toBe('light')
  })
})
