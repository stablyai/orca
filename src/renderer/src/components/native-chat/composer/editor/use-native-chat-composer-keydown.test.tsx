// @vitest-environment happy-dom

import { fireEvent, render } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  useNativeChatComposerKeyDown,
  type UseNativeChatComposerKeyDownArgs
} from './use-native-chat-composer-keydown'

afterEach(() => vi.restoreAllMocks())

const slashCompact: UseNativeChatComposerKeyDownArgs['autocomplete'] = {
  mode: 'slash',
  query: 'comp',
  triggerKey: '/:0',
  prefix: '/',
  dispatchable: true,
  grouped: false,
  commandsEnabled: true,
  skillsEnabled: false,
  skillStatus: 'ready',
  items: [
    { kind: 'command', id: 'compact', name: 'compact', token: '/compact', skillCollision: false }
  ]
}

function setup(
  enterToSend: boolean,
  composing = false,
  autocomplete: UseNativeChatComposerKeyDownArgs['autocomplete'] = { mode: 'none' }
) {
  function Composer(): React.JSX.Element {
    const [draft, setDraft] = useState('unfinished message')
    const [sent, setSent] = useState('')
    const onKeyDown = useNativeChatComposerKeyDown({
      autocomplete,
      activeSuggestion: 0,
      draft,
      mentionFiles: { files: [], loading: false, failed: false },
      completeMention: vi.fn(),
      isComposing: () => composing,
      completePickerItem: (item) => setDraft(item.token),
      dispatchPickerCommand: (item) => setSent(item.token),
      dismissPicker: vi.fn(),
      interrupt: vi.fn(),
      send: (intent) => {
        setSent(`${intent?.alternate ? 'alternate' : 'normal'}: ${draft}`)
        setDraft('')
      },
      setActiveSuggestion: vi.fn(),
      setDraft,
      setCaret: vi.fn(),
      enterToSend
    })
    return (
      <>
        <textarea value={draft} onChange={() => {}} onKeyDown={onKeyDown} />
        <output>{sent}</output>
      </>
    )
  }
  const { container } = render(<Composer />)
  const field = container.querySelector('textarea')!
  return {
    /** True when the handler claimed the key (preventDefault). */
    press: (init: KeyboardEventInit & { keyCode?: number } = {}) =>
      !fireEvent.keyDown(field, { key: 'Enter', ...init }),
    draft: () => field.value,
    sent: () => container.querySelector('output')!.textContent,
    endComposition: () => {
      composing = false
    }
  }
}

describe('composer send key', () => {
  it.each([
    ['Macintosh', { metaKey: true }, { ctrlKey: true }],
    ['Windows', { ctrlKey: true }, { metaKey: true }],
    ['Linux', { ctrlKey: true }, { metaKey: true }]
  ])('uses the send chord on %s when Enter inserts newlines', (platform, chord, other) => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(platform)
    const composer = setup(false)
    expect(composer.press()).toBe(false)
    expect(composer.press({ shiftKey: true })).toBe(false)
    expect(composer.press(other)).toBe(false)
    expect(composer.sent()).toBe('')
    expect(composer.press(chord)).toBe(true)
    expect(composer.sent()).toBe('normal: unfinished message')
    expect(composer.draft()).toBe('')
  })

  it('sends with plain Enter by default', () => {
    const composer = setup(true)
    expect(composer.press()).toBe(true)
    expect(composer.sent()).toBe('normal: unfinished message')
  })

  it('completes a slash command with Enter and dispatches it with the send chord', () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Macintosh')
    const composer = setup(false, false, slashCompact)
    composer.press()
    expect(composer.draft()).toBe('/compact')
    expect(composer.sent()).toBe('')
    composer.press({ metaKey: true })
    expect(composer.sent()).toBe('/compact')
  })
})

describe('composer send key during IME composition', () => {
  // Each way a browser reports an IME-owned Enter: the editor's own composition state, the
  // native isComposing flag, or keyCode 229 from IMEs that omit the flag.
  const imeSignals: [string, boolean, KeyboardEventInit & { keyCode?: number }][] = [
    ['an active composition', true, {}],
    ['isComposing', false, { isComposing: true }],
    ['keyCode 229', false, { keyCode: 229 }]
  ]

  describe.each([
    ['Enter sends', true],
    ['Enter inserts newlines', false]
  ])('when %s', (_mode, enterToSend) => {
    it.each(imeSignals)('never sends on %s', (_signal, composing, init) => {
      vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Macintosh')
      const composer = setup(enterToSend, composing)
      // The commit Enter is swallowed so it cannot reach the editor as a newline either.
      expect(composer.press(init)).toBe(true)
      expect(composer.press({ ...init, metaKey: true })).toBe(true)
      expect(composer.press({ ...init, shiftKey: true })).toBe(true)
      expect(composer.sent()).toBe('')
      expect(composer.draft()).toBe('unfinished message')
    })

    it.each(imeSignals)(
      'never picks or dispatches a slash command on %s',
      (_s, composing, init) => {
        vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Macintosh')
        const composer = setup(enterToSend, composing, slashCompact)
        composer.press(init)
        composer.press({ ...init, metaKey: true })
        expect(composer.sent()).toBe('')
        expect(composer.draft()).toBe('unfinished message')
      }
    )

    it('sends normally once the composition ends', () => {
      vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Macintosh')
      const composer = setup(enterToSend, true)
      composer.press(enterToSend ? {} : { metaKey: true })
      expect(composer.sent()).toBe('')
      composer.endComposition()
      composer.press(enterToSend ? {} : { metaKey: true })
      expect(composer.sent()).toBe('normal: unfinished message')
    })
  })
})
