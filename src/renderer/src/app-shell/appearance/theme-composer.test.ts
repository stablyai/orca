import { describe, expect, it } from 'vitest'
import { themeComposerPaint } from './theme-composer'

const MOVING = { reduceMotion: false, windowActive: true }

describe('themeComposerPaint', () => {
  it('paints nothing for a theme without composer', () => {
    expect(themeComposerPaint(undefined, MOVING)).toEqual({
      properties: {},
      smoothCaret: false,
      focusEdge: false,
      runningEdge: false,
      pulse: false
    })
  })

  it('maps fields to CSS variables with their defaults', () => {
    expect(
      themeComposerPaint(
        { caret: { style: 'smooth' }, focusEdge: { whileRunning: 'pulse' } },
        MOVING
      )
    ).toEqual({
      properties: {
        '--orca-composer-caret-width': '2px',
        '--orca-composer-focus-edge-color': 'var(--ring)',
        '--orca-composer-focus-edge-glow': '0%'
      },
      smoothCaret: true,
      focusEdge: true,
      runningEdge: true,
      pulse: true
    })
    expect(
      themeComposerPaint(
        {
          caret: { style: 'smooth', width: 3, color: '#f0f' },
          focusEdge: { color: '#0ff', glow: 0.4 }
        },
        MOVING
      ).properties
    ).toEqual({
      '--orca-composer-caret-color': '#f0f',
      '--orca-composer-caret-width': '3px',
      '--orca-composer-focus-edge-color': '#0ff',
      '--orca-composer-focus-edge-glow': '40%'
    })
  })

  it('drops motion under reduced motion and holds the pulse while the window is inactive', () => {
    const composer = {
      caret: { style: 'smooth' as const },
      focusEdge: { whileRunning: 'pulse' as const }
    }
    const reduced = themeComposerPaint(composer, { reduceMotion: true, windowActive: true })
    expect([reduced.smoothCaret, reduced.pulse, reduced.focusEdge, reduced.runningEdge]).toEqual([
      false,
      false,
      true,
      true
    ])
    expect(reduced.properties).not.toHaveProperty('--orca-composer-caret-width')
    const inactive = themeComposerPaint(composer, { reduceMotion: false, windowActive: false })
    expect([inactive.smoothCaret, inactive.pulse, inactive.runningEdge]).toEqual([
      true,
      false,
      true
    ])
  })
})
