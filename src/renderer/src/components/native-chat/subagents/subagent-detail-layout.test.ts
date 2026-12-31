// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import {
  DEFAULT_SUBAGENT_BESIDE_WIDTH_PX,
  MAX_SUBAGENT_BESIDE_WIDTH_PX,
  MIN_BESIDE_CONTAINER_WIDTH_PX,
  MIN_MAIN_CHAT_WIDTH_PX,
  MIN_SUBAGENT_BESIDE_WIDTH_PX,
  SUBAGENT_BESIDE_WIDTH_STORAGE_KEY,
  canShowSubagentBeside,
  clampSubagentBesideWidthPx,
  computeSubagentBesideWidthBounds,
  keyboardResizeSubagentBesideWidthPx,
  parseSubagentBesideWidthPx,
  parseSubagentDetailPresentationPreference,
  readSubagentBesideWidthPx,
  resizeSubagentBesideWidthPx,
  resolveSubagentDetailPresentation,
  writeSubagentBesideWidthPx
} from './subagent-detail-layout'
import {
  NATIVE_CHAT_SUBAGENT_SHEET_ATTRIBUTE,
  closeNativeChatSubagentOnEscape,
  openNativeChatSubagent,
  resetNativeChatSubagentForSession,
  retireNativeChatSubagentViews,
  setNativeChatSubagentPresentation,
  readNativeChatOpenSubagent,
  readNativeChatSubagentPresentationOverride
} from '@/lib/agent-session/navigation/native-chat-open-subagent'

afterEach(() => {
  retireNativeChatSubagentViews('tab-a')
  retireNativeChatSubagentViews('tab-b')
  localStorage.clear()
})

describe('resolveSubagentDetailPresentation', () => {
  it('defaults to sheet for everyone even on wide containers', () => {
    expect(
      resolveSubagentDetailPresentation({
        preferredMode: 'sheet',
        sessionOverrideMode: null,
        containerWidthPx: 1400
      })
    ).toBe('sheet')
  })

  it('opens beside chat when explicitly toggled on a wide container', () => {
    expect(
      resolveSubagentDetailPresentation({
        preferredMode: 'sheet',
        sessionOverrideMode: 'beside',
        containerWidthPx: MIN_BESIDE_CONTAINER_WIDTH_PX
      })
    ).toBe('beside')
  })

  it('falls back to sheet automatically when container width is below the beside threshold', () => {
    expect(canShowSubagentBeside(MIN_BESIDE_CONTAINER_WIDTH_PX - 1)).toBe(false)
    expect(canShowSubagentBeside(MIN_BESIDE_CONTAINER_WIDTH_PX)).toBe(true)
    expect(
      resolveSubagentDetailPresentation({
        preferredMode: 'beside',
        sessionOverrideMode: null,
        containerWidthPx: MIN_BESIDE_CONTAINER_WIDTH_PX - 1
      })
    ).toBe('sheet')
    expect(
      resolveSubagentDetailPresentation({
        preferredMode: 'sheet',
        sessionOverrideMode: 'beside',
        containerWidthPx: 640
      })
    ).toBe('sheet')
  })

  it('falls back to sheet when container width is unknown, zero, negative, or non-finite', () => {
    for (const width of [null, undefined, 0, -200, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(
        resolveSubagentDetailPresentation({
          preferredMode: 'beside',
          sessionOverrideMode: 'beside',
          containerWidthPx: width
        })
      ).toBe('sheet')
    }
  })

  it('uses wide-screen default preference on wide panes and respects explicit sheet override', () => {
    expect(
      resolveSubagentDetailPresentation({
        preferredMode: 'beside',
        sessionOverrideMode: null,
        containerWidthPx: 1200
      })
    ).toBe('beside')
    expect(
      resolveSubagentDetailPresentation({
        preferredMode: 'beside',
        sessionOverrideMode: 'sheet',
        containerWidthPx: 1200
      })
    ).toBe('sheet')
  })
})

describe('subagent beside width bounds and resize math', () => {
  it('computes clamped bounds preserving minimum main chat width, minimum side width, and max ratio', () => {
    // At 860px: 860 - 420 = 440, 860 * 0.55 = 473 -> capped by min main chat width at 440.
    expect(computeSubagentBesideWidthBounds(860)).toEqual({
      minWidthPx: MIN_SUBAGENT_BESIDE_WIDTH_PX,
      maxWidthPx: 860 - MIN_MAIN_CHAT_WIDTH_PX
    })
    // At 1200px: 1200 - 420 = 780, 1200 * 0.55 = 660 -> capped by ratio at 660.
    expect(computeSubagentBesideWidthBounds(1200)).toEqual({
      minWidthPx: 340,
      maxWidthPx: 660
    })
    // At 1800px: capped by MAX_SUBAGENT_BESIDE_WIDTH_PX (760).
    expect(computeSubagentBesideWidthBounds(1800)).toEqual({
      minWidthPx: 340,
      maxWidthPx: MAX_SUBAGENT_BESIDE_WIDTH_PX
    })
    // Never overflows a very small container.
    expect(computeSubagentBesideWidthBounds(280)).toEqual({
      minWidthPx: 280,
      maxWidthPx: 280
    })
  })

  it('clamps desired widths safely and shrinks when container narrows', () => {
    expect(clampSubagentBesideWidthPx(100, 1200)).toBe(340)
    expect(clampSubagentBesideWidthPx(900, 1200)).toBe(660)
    expect(clampSubagentBesideWidthPx(580, 960)).toBe(528)
    expect(clampSubagentBesideWidthPx(Number.NaN, 1200)).toBe(DEFAULT_SUBAGENT_BESIDE_WIDTH_PX)
  })

  it('drags left to widen and right to narrow with clamped bounds', () => {
    expect(
      resizeSubagentBesideWidthPx({
        startWidthPx: 420,
        startClientX: 700,
        currentClientX: 600,
        containerWidthPx: 1200
      })
    ).toBe(520)
    expect(
      resizeSubagentBesideWidthPx({
        startWidthPx: 420,
        startClientX: 700,
        currentClientX: 1100,
        containerWidthPx: 1200
      })
    ).toBe(340)
    expect(
      resizeSubagentBesideWidthPx({
        startWidthPx: 420,
        startClientX: 700,
        currentClientX: 100,
        containerWidthPx: 1200
      })
    ).toBe(660)
  })

  it('supports keyboard resize with ArrowLeft, ArrowRight, Shift, Home, and End', () => {
    expect(
      keyboardResizeSubagentBesideWidthPx({
        currentWidthPx: 420,
        key: 'ArrowLeft',
        shiftKey: false,
        containerWidthPx: 1200
      })
    ).toBe(436)
    expect(
      keyboardResizeSubagentBesideWidthPx({
        currentWidthPx: 420,
        key: 'ArrowLeft',
        shiftKey: true,
        containerWidthPx: 1200
      })
    ).toBe(484)
    expect(
      keyboardResizeSubagentBesideWidthPx({
        currentWidthPx: 420,
        key: 'ArrowRight',
        shiftKey: false,
        containerWidthPx: 1200
      })
    ).toBe(404)
    expect(
      keyboardResizeSubagentBesideWidthPx({
        currentWidthPx: 420,
        key: 'Home',
        shiftKey: false,
        containerWidthPx: 1200
      })
    ).toBe(340)
    expect(
      keyboardResizeSubagentBesideWidthPx({
        currentWidthPx: 420,
        key: 'End',
        shiftKey: false,
        containerWidthPx: 1200
      })
    ).toBe(660)
    expect(
      keyboardResizeSubagentBesideWidthPx({
        currentWidthPx: 420,
        key: 'Enter',
        shiftKey: false,
        containerWidthPx: 1200
      })
    ).toBeNull()
  })
})

describe('persisted preference and width hydration', () => {
  it('hydrates valid preference values and defaults corrupt or missing values to sheet', () => {
    expect(parseSubagentDetailPresentationPreference(true)).toBe('beside')
    expect(parseSubagentDetailPresentationPreference('beside')).toBe('beside')
    expect(parseSubagentDetailPresentationPreference(false)).toBe('sheet')
    expect(parseSubagentDetailPresentationPreference('sheet')).toBe('sheet')
    expect(parseSubagentDetailPresentationPreference(undefined)).toBe('sheet')
    expect(parseSubagentDetailPresentationPreference(null)).toBe('sheet')
    expect(parseSubagentDetailPresentationPreference('invalid')).toBe('sheet')
    expect(parseSubagentDetailPresentationPreference(42)).toBe('sheet')
    expect(parseSubagentDetailPresentationPreference({ mode: 'beside' })).toBe('sheet')
  })

  it('parses, persists, and recovers safely from corrupt or throwing storage for beside width', () => {
    expect(parseSubagentBesideWidthPx(512)).toBe(512)
    expect(parseSubagentBesideWidthPx('480')).toBe(480)
    expect(parseSubagentBesideWidthPx(100)).toBe(MIN_SUBAGENT_BESIDE_WIDTH_PX)
    expect(parseSubagentBesideWidthPx(9999)).toBe(MAX_SUBAGENT_BESIDE_WIDTH_PX)
    expect(parseSubagentBesideWidthPx('corrupt')).toBe(DEFAULT_SUBAGENT_BESIDE_WIDTH_PX)
    expect(parseSubagentBesideWidthPx(null)).toBe(DEFAULT_SUBAGENT_BESIDE_WIDTH_PX)

    writeSubagentBesideWidthPx(localStorage, 540)
    expect(readSubagentBesideWidthPx(localStorage)).toBe(540)

    localStorage.setItem(SUBAGENT_BESIDE_WIDTH_STORAGE_KEY, '{broken')
    expect(readSubagentBesideWidthPx(localStorage)).toBe(DEFAULT_SUBAGENT_BESIDE_WIDTH_PX)

    const throwingStorage = {
      getItem: () => {
        throw new Error('blocked')
      },
      setItem: () => {
        throw new Error('quota')
      }
    }
    expect(readSubagentBesideWidthPx(throwingStorage)).toBe(DEFAULT_SUBAGENT_BESIDE_WIDTH_PX)
    expect(() => writeSubagentBesideWidthPx(throwingStorage, 500)).not.toThrow()
  })
})

describe('per-chat subagent selection, switching, isolation, and Escape scoping', () => {
  it('reuses the single side pane on subagent switch, preserves beside mode, and isolates chats', () => {
    const paneA = 'tab-a:chat-1'
    const paneB = 'tab-b:chat-2'

    // Open subagent A and toggle to beside mode.
    openNativeChatSubagent(paneA, 'agent-a')
    setNativeChatSubagentPresentation(paneA, 'beside')
    expect(readNativeChatOpenSubagent(paneA)?.agentId).toBe('agent-a')
    expect(readNativeChatSubagentPresentationOverride(paneA)).toBe('beside')

    // Selecting subagent B in the same chat replaces A in the single pane and preserves beside mode.
    openNativeChatSubagent(paneA, 'agent-b')
    expect(readNativeChatOpenSubagent(paneA)?.agentId).toBe('agent-b')
    expect(readNativeChatSubagentPresentationOverride(paneA)).toBe('beside')

    // Another chat pane remains completely isolated (default null override, no open subagent).
    expect(readNativeChatOpenSubagent(paneB)).toBeNull()
    expect(readNativeChatSubagentPresentationOverride(paneB)).toBeNull()

    // Closing clears only the selected subagent for paneA; paneA keeps its beside choice for this session.
    openNativeChatSubagent(paneA, null)
    expect(readNativeChatOpenSubagent(paneA)).toBeNull()
    expect(readNativeChatSubagentPresentationOverride(paneA)).toBe('beside')

    // Switching sessions inside the same pane clears both selection and per-chat presentation override.
    openNativeChatSubagent(paneA, 'agent-c')
    resetNativeChatSubagentForSession(paneA)
    expect(readNativeChatOpenSubagent(paneA)).toBeNull()
    expect(readNativeChatSubagentPresentationOverride(paneA)).toBeNull()
  })

  it('closes the beside pane on Escape inside it without swallowing Escape from the main chat composer', () => {
    const paneKey = 'tab-a:chat-esc'
    openNativeChatSubagent(paneKey, 'agent-a')
    setNativeChatSubagentPresentation(paneKey, 'beside')

    const besidePane = document.createElement('div')
    besidePane.setAttribute(NATIVE_CHAT_SUBAGENT_SHEET_ATTRIBUTE, 'beside')
    besidePane.setAttribute('role', 'region')
    const besideButton = document.createElement('button')
    besidePane.appendChild(besideButton)

    const mainComposer = document.createElement('textarea')
    document.body.append(besidePane, mainComposer)

    try {
      // Escape originating outside the beside pane (e.g. main chat composer) must NOT be prevented or close it.
      let mainPrevented = false
      closeNativeChatSubagentOnEscape(
        {
          key: 'Escape',
          defaultPrevented: false,
          target: mainComposer,
          currentTarget: besidePane,
          preventDefault: () => {
            mainPrevented = true
          }
        },
        paneKey
      )
      expect(mainPrevented).toBe(false)
      expect(readNativeChatOpenSubagent(paneKey)?.agentId).toBe('agent-a')

      // Escape originating inside the beside pane closes it cleanly.
      let besidePrevented = false
      closeNativeChatSubagentOnEscape(
        {
          key: 'Escape',
          defaultPrevented: false,
          target: besideButton,
          currentTarget: besidePane,
          preventDefault: () => {
            besidePrevented = true
          }
        },
        paneKey
      )
      expect(besidePrevented).toBe(true)
      expect(readNativeChatOpenSubagent(paneKey)).toBeNull()
    } finally {
      besidePane.remove()
      mainComposer.remove()
    }
  })
})
