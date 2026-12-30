import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildDefaultTerminalOptions } from './pane-terminal-options'

describe('buildDefaultTerminalOptions', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('uses the shared font chain with bundled symbols, CJK fallbacks, and overlapping-glyph rescaling', () => {
    vi.stubGlobal('navigator', {
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
      languages: ['ko-KR'],
      language: 'ko-KR'
    })
    const options = buildDefaultTerminalOptions()
    expect(options.fontFamily).toBe(
      '"SF Mono", "Menlo", "Monaco", "Cascadia Mono", "Consolas", "DejaVu Sans Mono", "Liberation Mono", "Orca Nerd Font Symbols", "Symbols Nerd Font Mono", "MesloLGS Nerd Font", "JetBrainsMono Nerd Font", "Hack Nerd Font", "Malgun Gothic", "Microsoft YaHei", "Yu Gothic", "Meiryo", "Microsoft JhengHei", monospace'
    )
    expect(options.rescaleOverlappingGlyphs).toBe(true)
  })
})
