import { describe, expect, it } from 'vitest'
import { buildSpriteAnimationCss, spriteStartColumn } from './sprite-animation-css'

const base = {
  keyframesId: 'test',
  fps: 8,
  frameWidth: 192,
  scale: 1,
  rowOffsetY: -1872,
  frameDurationsMs: undefined
}

describe('buildSpriteAnimationCss startColumn', () => {
  it('renders a single look still at its column offset', () => {
    const { keyframesCss, animationCss } = buildSpriteAnimationCss({
      ...base,
      frames: 1,
      startColumn: 5
    })
    expect(keyframesCss).toBe(
      '@keyframes pet-test { from { background-position: -960px -1872px; } to { background-position: -1152px -1872px; } }'
    )
    expect(animationCss).toBe('pet-test 0.125s steps(1) infinite')
  })

  it('shifts multi-frame strips and per-frame stops by the start column', () => {
    const uniform = buildSpriteAnimationCss({ ...base, frames: 2, startColumn: 3 })
    expect(uniform.keyframesCss).toContain('from { background-position: -576px -1872px; }')
    expect(uniform.keyframesCss).toContain('to { background-position: -960px -1872px; }')

    const uneven = buildSpriteAnimationCss({
      ...base,
      frames: 2,
      startColumn: 3,
      frameDurationsMs: [100, 300]
    })
    expect(uneven.keyframesCss).toBe(
      '@keyframes pet-test { 0% { background-position: -576px -1872px; } 25% { background-position: -768px -1872px; } }'
    )
  })

  it('defaults to column zero when startColumn is absent', () => {
    const { keyframesCss } = buildSpriteAnimationCss({ ...base, frames: 8 })
    expect(keyframesCss).toContain('from { background-position: 0px -1872px; }')
  })
})

describe('spriteStartColumn', () => {
  it('sanitizes untrusted persisted values', () => {
    expect(spriteStartColumn(undefined)).toBe(0)
    expect(spriteStartColumn(0)).toBe(0)
    expect(spriteStartColumn(7)).toBe(7)
    expect(spriteStartColumn(-3)).toBe(0)
    expect(spriteStartColumn(2.9)).toBe(2)
    expect(spriteStartColumn(Number.NaN)).toBe(0)
    expect(spriteStartColumn(Number.POSITIVE_INFINITY)).toBe(0)
  })
})
