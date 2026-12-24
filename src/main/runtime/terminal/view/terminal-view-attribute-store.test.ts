import { beforeEach, describe, expect, it } from 'vitest'
import {
  _resetTerminalViewAttributesForTest,
  admitPairedCreateColors,
  forgetPairedClientTheme,
  getPairedClientThemes,
  getTerminalViewAttributes,
  getTerminalViewerColors,
  registerTerminalViewAttributesApplier,
  setPairedClientTheme,
  setPairedClientThemesListener,
  setPairedViewAttributes,
  setPairedViewerColors
} from './terminal-view-attribute-store'
import {
  TERMINAL_VIEW_ANSI_COLOR_COUNT,
  terminalViewColorQueryReplyColors,
  type TerminalViewAttributes,
  type TerminalViewRgb
} from '../../../../shared/terminal/protocol/queries/terminal-view-attributes'

function makeAttributes(
  foreground: TerminalViewRgb,
  background: TerminalViewRgb,
  colorSchemeMode: 'dark' | 'light'
): TerminalViewAttributes {
  const ansi: TerminalViewRgb[] = Array.from({ length: TERMINAL_VIEW_ANSI_COLOR_COUNT }, (_, i) => [
    i,
    i,
    i
  ])
  return {
    foreground,
    background,
    cursor: foreground,
    ansi,
    colorSchemeMode,
    cursorStyle: 'block',
    cursorBlink: false
  }
}

describe('admitPairedCreateColors', () => {
  beforeEach(() => {
    _resetTerminalViewAttributesForTest()
  })

  it('never reapplies host-wide appearance to existing emulators on alternating headless launches and pins differing themes', () => {
    const dark = makeAttributes([230, 230, 230], [20, 20, 20], 'dark')
    const light = makeAttributes([20, 20, 20], [245, 245, 245], 'light')
    const darkColors = terminalViewColorQueryReplyColors(dark)
    const lightColors = terminalViewColorQueryReplyColors(light)

    // Initial host-wide push from client A via terminal.setViewerColors.
    setPairedViewerColors(darkColors)
    setPairedViewAttributes(dark)

    let globalApplyCount = 0
    registerTerminalViewAttributesApplier(() => {
      globalApplyCount += 1
    })

    // Alternating launches between client B (light) and client A (dark).
    for (let i = 0; i < 10; i++) {
      const lightSpawn = admitPairedCreateColors({
        terminalColorQueryReplies: lightColors,
        terminalViewAttributes: light,
        colorClient: { key: 'client-b' }
      })
      expect(lightSpawn).toEqual({
        launcherColorQueryReplies: lightColors,
        launcherViewAttributes: light,
        launcherColorKey: 'client-b'
      })

      const darkSpawn = admitPairedCreateColors({
        terminalColorQueryReplies: darkColors,
        terminalViewAttributes: dark,
        colorClient: { key: 'client-a' }
      })
      expect(darkSpawn).toEqual({})
    }

    expect(globalApplyCount).toBe(0)
    expect(getTerminalViewerColors()).toEqual(darkColors)
    expect(getTerminalViewAttributes()).toEqual(dark)
  })
  it('seeds a cold headless host once and binds the creator whose palette the host cannot vouch for', () => {
    const dark = makeAttributes([230, 230, 230], [20, 20, 20], 'dark')
    const light = makeAttributes([20, 20, 20], [245, 245, 245], 'light')
    const darkColors = terminalViewColorQueryReplyColors(dark)
    const lightColors = terminalViewColorQueryReplyColors(light)

    let globalApplyCount = 0
    registerTerminalViewAttributesApplier(() => {
      globalApplyCount += 1
    })

    // The first create races its client's first push: colours match the seed, but the host has no palette yet, so
    // the PTY follows its creator rather than whichever viewer next pushes a host-wide theme.
    expect(
      admitPairedCreateColors({
        terminalColorQueryReplies: darkColors,
        terminalViewAttributes: dark,
        colorClient: { key: 'client-a' }
      })
    ).toEqual({
      launcherColorQueryReplies: darkColors,
      launcherViewAttributes: dark,
      launcherColorKey: 'client-a'
    })
    expect(getTerminalViewerColors()).toEqual(darkColors)
    expect(getTerminalViewAttributes()).toBeNull()
    expect(getPairedClientThemes()).toEqual({
      'client-a': { colors: darkColors, attributes: dark }
    })

    // A differing creator is pinned to itself and does not replace the seed.
    expect(
      admitPairedCreateColors({
        terminalColorQueryReplies: lightColors,
        colorClient: { key: 'client-b' }
      })
    ).toEqual({
      launcherColorQueryReplies: lightColors,
      launcherColorKey: 'client-b'
    })
    expect(getTerminalViewerColors()).toEqual(darkColors)
    // One that cannot be followed is not frozen on its launch theme.
    expect(admitPairedCreateColors({ terminalColorQueryReplies: lightColors })).toEqual({})
    expect(globalApplyCount).toBe(0)
  })

  it("keeps the client's pushed theme over an older create's colours and never re-adds a departed client", () => {
    const dark = makeAttributes([230, 230, 230], [20, 20, 20], 'dark')
    const light = makeAttributes([20, 20, 20], [245, 245, 245], 'light')
    const darkColors = terminalViewColorQueryReplyColors(dark)
    const lightColors = terminalViewColorQueryReplyColors(light)
    const host = makeAttributes([255, 255, 255], [51, 102, 153], 'dark')
    setPairedViewerColors(terminalViewColorQueryReplyColors(host))
    setPairedViewAttributes(host)

    // The client went light; a pane mounted while it was dark creates with its old colours.
    setPairedClientTheme('client-a', lightColors, light)
    expect(
      admitPairedCreateColors({
        terminalColorQueryReplies: darkColors,
        terminalViewAttributes: dark,
        colorClient: { key: 'client-a' }
      })
    ).toMatchObject({ launcherColorKey: 'client-a' })
    expect(getPairedClientThemes()).toEqual({
      'client-a': { colors: lightColors, attributes: light }
    })

    // A create still in flight when its client's connection closed neither pins nor re-adds the client.
    forgetPairedClientTheme('client-a')
    const closed = new AbortController()
    closed.abort()
    expect(
      admitPairedCreateColors({
        terminalColorQueryReplies: darkColors,
        terminalViewAttributes: dark,
        colorClient: { key: 'client-a', signal: closed.signal }
      })
    ).toEqual({})
    expect(getPairedClientThemes()).toEqual({})
  })

  it("follows only the pinning client's own pushes and drops its theme when it leaves", () => {
    const dark = makeAttributes([230, 230, 230], [20, 20, 20], 'dark')
    const light = makeAttributes([20, 20, 20], [245, 245, 245], 'light')
    const darkColors = terminalViewColorQueryReplyColors(dark)
    const lightColors = terminalViewColorQueryReplyColors(light)
    const published: unknown[] = []
    setPairedClientThemesListener((themes) => published.push(themes))

    setPairedViewerColors(darkColors)
    setPairedViewAttributes(dark)
    expect(
      admitPairedCreateColors({
        terminalColorQueryReplies: lightColors,
        terminalViewAttributes: light,
        colorClient: { key: 'client-a' }
      })
    ).toMatchObject({
      launcherColorKey: 'client-a'
    })
    expect(getPairedClientThemes()).toEqual({
      'client-a': { colors: lightColors, attributes: light }
    })

    // Client B's push leaves client A's pin alone.
    setPairedClientTheme('client-b', darkColors, dark)
    expect(getPairedClientThemes()['client-a']).toEqual({ colors: lightColors, attributes: light })
    // Client A switches to dark: its pin follows, and a colours-only push drops a contradicting palette.
    setPairedClientTheme('client-a', darkColors, light)
    expect(getPairedClientThemes()).toEqual({
      'client-a': { colors: darkColors },
      'client-b': { colors: darkColors, attributes: dark }
    })

    forgetPairedClientTheme('client-a')
    expect(getPairedClientThemes()).toEqual({
      'client-b': { colors: darkColors, attributes: dark }
    })
    expect(published.at(-1)).toEqual(getPairedClientThemes())
  })
})
