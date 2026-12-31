// @vitest-environment happy-dom
import { act, type ReactNode, useEffect, useRef, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'

const keyboardDismiss = vi.hoisted(() =>
  vi.fn(() => {
    if (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement) {
      document.activeElement.blur()
    }
  })
)
const hapticsSelection = vi.hoisted(() => vi.fn())
const mainFocusSpy = vi.hoisted(() => vi.fn())

vi.mock('react-native', async () => {
  // @ts-expect-error TS7016: react-native-web ships no type declarations.
  const rnw = await import('react-native-web')
  return {
    ...rnw,
    Platform: { OS: 'web', select: (opts: Record<string, unknown>) => opts.web ?? opts.default },
    Keyboard: { ...rnw.Keyboard, dismiss: keyboardDismiss },
    useWindowDimensions: () => ({ width: 390, height: 844 })
  }
})
vi.mock('@react-native-async-storage/async-storage', async () => {
  const { createInMemoryAsyncStorage } =
    await import('../../../../test-support/in-memory-async-storage')
  return { default: createInMemoryAsyncStorage() }
})
vi.mock('expo-modules-core', () => ({
  requireOptionalNativeModule: () => null
}))
vi.mock('expo-localization', () => ({
  getLocales: () => [{ languageCode: 'en', languageTag: 'en-US' }]
}))
vi.mock('../../../../i18n/use-mobile-translation', () => ({
  useMobileTranslation:
    () => (_key: string, fallback: string, params?: Record<string, string | number>) =>
      params
        ? fallback.replace(/\{\{(\w+)\}\}/g, (_match, name: string) => String(params[name] ?? ''))
        : fallback
}))
vi.mock('../../../../platform/haptics/haptics', () => ({
  triggerSelection: hapticsSelection,
  triggerStart: vi.fn()
}))
vi.mock('../../../../layout/side-safe-area', () => ({
  useWindowSafeAreaInsets: () => ({ top: 59, bottom: 34, left: 0, right: 0 })
}))
vi.mock('../../../../components/bottom-drawer/BottomDrawer', () => ({
  BottomDrawer: ({
    visible,
    dismissKeyboardOnHide = true,
    children,
    footer
  }: {
    visible: boolean
    dismissKeyboardOnHide?: boolean
    children: ReactNode
    footer?: ReactNode
  }) => {
    const wasVisibleRef = useRef(visible)
    useEffect(() => {
      if (wasVisibleRef.current && !visible && dismissKeyboardOnHide) {
        keyboardDismiss()
      }
      wasVisibleRef.current = visible
    }, [dismissKeyboardOnHide, visible])
    return visible ? (
      <div data-testid="mock-bottom-drawer">
        {children}
        {footer}
      </div>
    ) : null
  }
}))
vi.mock('react-native-reanimated', async () => {
  // @ts-expect-error TS7016: react-native-web ships no type declarations.
  const rnw = await import('react-native-web')
  return {
    default: { View: rnw.View, createAnimatedComponent: (component: unknown) => component },
    useSharedValue: (v: number) => ({ value: v }),
    useAnimatedStyle: () => ({}),
    withTiming: (v: number) => v,
    cubicBezier: () => ({}),
    Easing: { bezier: () => (t: number) => t },
    ReduceMotion: { Never: 'never' }
  }
})
vi.mock('lucide-react-native', () => {
  const icon = () => null
  return {
    ArrowUp: icon,
    Check: icon,
    ChevronDown: icon,
    ChevronLeft: icon,
    ChevronUp: icon,
    CornerDownRight: icon,
    EyeOff: icon,
    Goal: icon,
    ListEnd: icon,
    MessageSquareText: icon,
    Mic: icon,
    Paperclip: icon,
    Pencil: icon,
    Plus: icon,
    Quote: icon,
    RotateCcw: icon,
    Square: icon,
    Trash2: icon,
    X: icon
  }
})
vi.mock(
  '../quotes/use-mobile-native-chat-selection-quote',
  async () => import('../quotes/use-mobile-native-chat-selection-quote.web')
)
vi.mock('../field/MobileNativeChatComposerAllocation', () => ({
  MobileNativeChatComposerAllocation: ({ children }: { children: ReactNode }) => <>{children}</>,
  useMobileNativeChatComposerAllocation: () => null
}))
vi.mock('../field/use-mobile-native-chat-composer-collapse', () => ({
  useMobileNativeChatComposerCollapse: () => ({
    frame: {},
    field: {},
    fade: {},
    onContentLayout: () => {},
    onSlotWidth: () => {}
  })
}))
vi.mock('../field/MobileNativeChatComposerPromptSuggestionSurface', () => ({
  MobileNativeChatComposerPromptSuggestionSurface: ({
    ref,
    value,
    onChangeText
  }: {
    ref?: React.Ref<{ focus: () => void }>
    value: string
    onChangeText: (text: string) => void
  }) => (
    <textarea
      data-testid="main-composer-input"
      value={value}
      ref={(el) => {
        if (ref && typeof ref === 'object' && 'current' in ref) {
          ref.current = el
            ? {
                focus: () => {
                  mainFocusSpy()
                  el.focus()
                }
              }
            : null
        }
      }}
      onChange={(e) => onChangeText(e.target.value)}
    />
  )
}))
vi.mock('../field/MobileNativeChatComposerModeRow', () => ({
  MobileNativeChatComposerModeRow: () => null
}))
vi.mock('../attachments/MobileNativeChatComposerAttachments', () => ({
  MobileNativeChatComposerAttachments: () => null
}))
vi.mock('../attachments/MobileNativeChatComposerAttachButton', () => ({
  MobileNativeChatComposerAttachButton: () => null
}))
vi.mock('../menus/MobileNativeChatComposerMenu', () => ({
  MobileNativeChatComposerSuggestions: () => null
}))
vi.mock('../menus/use-mobile-native-chat-mention-bots', () => ({
  useMobileNativeChatMentionBots: () => undefined
}))
vi.mock('../../mcp/MobileNativeChatMcpTray', () => ({
  MobileNativeChatMcpTray: () => null
}))
vi.mock('../../slack-mirror/MobileSlackMirrorItem', () => ({
  MobileSlackMirrorItem: () => null
}))
vi.mock('../../usage/MobileNativeChatAccountUsageSheet', () => ({
  MobileNativeChatAccountUsageSheet: () => null
}))

import type { TextInputInstance } from 'react-native'
import { MobileNativeChatComposer } from '../MobileNativeChatComposer'
import type { MobileNativeChatSendIntent } from '../delivery/mobile-native-chat-send'
import {
  closeMobileNativeChatTabDraft,
  readMobileNativeChatDraftText,
  returnMobileNativeChatInFlightSend,
  setMobileNativeChatDraftText,
  useMobileNativeChatDraft
} from '../drafts/mobile-native-chat-draft-store'
import {
  mobileNativeChatDraftDestination,
  readMobileNativeChatDraftInputs
} from '../drafts/mobile-native-chat-draft-inputs'
import { beginMobileNativeChatInFlightSend } from '../delivery/mobile-native-chat-in-flight-sends'
import { NATIVE_CHAT_QUOTE_SOURCE_PROPS } from '../../../../../../src/shared/native-chat/input/quotes/native-chat-quote-selection'

const roots: Root[] = []
const openedScopes: string[] = []

afterEach(() => {
  keyboardDismiss.mockClear()
  hapticsSelection.mockClear()
  mainFocusSpy.mockClear()
  while (roots.length > 0) {
    act(() => roots.pop()?.unmount())
  }
  document.getSelection()?.removeAllRanges()
  while (openedScopes.length > 0) {
    const scope = openedScopes.pop()
    if (scope) {
      closeMobileNativeChatTabDraft(scope)
    }
  }
  document.body.replaceChildren()
})

function selectTextIn(element: Element): void {
  const textNode = element.firstChild
  if (!textNode) {
    throw new Error('Expected text node inside element')
  }
  const range = document.createRange()
  range.selectNodeContents(textNode)
  const selection = document.getSelection()
  act(() => {
    selection?.removeAllRanges()
    selection?.addRange(range)
    document.dispatchEvent(new Event('selectionchange'))
  })
}

function click(el: Element | null): void {
  if (!(el instanceof HTMLElement)) {
    throw new Error('Expected clickable HTMLElement')
  }
  act(() => {
    el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
    el.click()
  })
}

function setTextareaValue(el: Element | null, value: string): void {
  if (!(el instanceof HTMLTextAreaElement)) {
    throw new Error('Expected HTMLTextAreaElement')
  }
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
  act(() => {
    setter?.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

function mountComposer(opts: {
  scope: string
  onSend: (text: string, intent?: MobileNativeChatSendIntent) => Promise<boolean>
  initialText?: string
  editSession?: { cancel: () => void; refuseCommand: (text: string) => boolean; locked: boolean }
}) {
  openedScopes.push(opts.scope)
  if (opts.initialText !== undefined) {
    act(() => {
      setMobileNativeChatDraftText(opts.scope, opts.initialText!)
    })
  }
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  roots.push(root)
  mainFocusSpy.mockClear()

  function Harness() {
    const value = useMobileNativeChatDraft(opts.scope)
    const [editGeneration, setEditGeneration] = useState(0)
    const inputRef = useRef<TextInputInstance | null>(null)

    return (
      <div>
        <div {...NATIVE_CHAT_QUOTE_SOURCE_PROPS} data-reply-id="reply-1">
          <p data-testid="passage-1">safe to run during deployment</p>
          <p data-testid="passage-2">affects all workspaces</p>
          <p data-testid="passage-hidden">
            {'hidden \u{E0069}\u{E0067}\u{E006E}\u{E006F}\u{E0072}\u{E0065} passage'}
          </p>
        </div>
        <MobileNativeChatComposer
          draftScopeKey={opts.scope}
          sendSurfaceId={opts.scope}
          inputRef={inputRef}
          editSession={opts.editSession}
          value={value}
          onChangeText={(next) => {
            setEditGeneration((n) => n + 1)
            setMobileNativeChatDraftText(opts.scope, next)
          }}
          onSend={opts.onSend}
          getSendCompletionGeneration={() => 0}
          getComposerEditGeneration={() => editGeneration}
        />
      </div>
    )
  }

  act(() => {
    root.render(<Harness />)
  })

  return { container, mainFocusSpy }
}

describe('MobileNativeChatAnnotations end-to-end flow', () => {
  it('supports multi-passage Comment -> Save in place -> Review/Edit/Delete -> Send all as one message', async () => {
    const sent: Array<{ text: string; intent?: MobileNativeChatSendIntent }> = []
    const onSend = vi.fn(async (text: string, intent?: MobileNativeChatSendIntent) => {
      sent.push({ text, intent })
      return true
    })
    const { container, mainFocusSpy } = mountComposer({
      scope: 'host\0wt\0tab-e2e',
      onSend
    })

    // Step 1: Select first passage and tap Comment.
    selectTextIn(container.querySelector('[data-testid="passage-1"]')!)
    expect(container.querySelector('[data-testid="selection-quote-tab"]')).not.toBeNull()
    click(container.querySelector('[data-testid="selection-comment-button"]'))

    // Selection is cleared, editor opens, main composer is NOT focused.
    const mainInput = container.querySelector('[data-testid="main-composer-input"]')
    expect(document.getSelection()?.isCollapsed ?? true).toBe(true)
    expect(container.querySelector('[data-testid="annotation-editor-sheet"]')).not.toBeNull()
    expect(mainFocusSpy).not.toHaveBeenCalled()
    expect(document.activeElement).not.toBe(mainInput)

    // Save requires non-empty comment.
    const saveButton = container.querySelector('[aria-label="Save"]')
    expect(saveButton?.getAttribute('aria-disabled')).toBe('true')
    setTextareaValue(
      container.querySelector('[data-testid="annotation-editor-input"]'),
      'Verify no table locks.'
    )
    click(container.querySelector('[aria-label="Save"]'))

    // Editor closes, keyboard dismisses, main composer stays unfocused, tray shows 1 annotation.
    expect(container.querySelector('[data-testid="annotation-editor-sheet"]')).toBeNull()
    expect(keyboardDismiss).toHaveBeenCalled()
    expect(mainFocusSpy).not.toHaveBeenCalled()
    expect(document.activeElement).not.toBe(mainInput)
    expect(container.querySelector('[data-testid="annotations-tray-tab"]')?.textContent).toContain(
      '1 annotation'
    )

    // Step 2: Select second passage and save a second annotation.
    selectTextIn(container.querySelector('[data-testid="passage-2"]')!)
    click(container.querySelector('[data-testid="selection-comment-button"]'))
    setTextareaValue(
      container.querySelector('[data-testid="annotation-editor-input"]'),
      'Scope to runtime workspace.'
    )
    click(container.querySelector('[aria-label="Save"]'))
    expect(container.querySelector('[data-testid="annotations-tray-tab"]')?.textContent).toContain(
      '2 annotations'
    )

    // Step 3: Open review sheet, edit #2, add a 3rd then delete #1, and Send all.
    click(container.querySelector('[data-testid="annotations-tray-open"]'))
    expect(container.querySelector('[data-testid="annotations-review-sheet"]')).not.toBeNull()
    const footer = container.querySelector<HTMLElement>('[data-testid="annotations-sheet-footer"]')
    expect(footer?.style.paddingBottom).toBe('50px')
    expect(container.querySelector('[data-testid="annotation-item-0"]')?.textContent).toContain(
      'Verify no table locks.'
    )
    expect(container.querySelector('[data-testid="annotation-item-1"]')?.textContent).toContain(
      'Scope to runtime workspace.'
    )

    click(container.querySelector('[data-testid="annotation-edit-1"]'))
    expect(container.querySelector('[data-testid="annotation-editor-sheet"]')).not.toBeNull()
    setTextareaValue(
      container.querySelector('[data-testid="annotation-editor-input"]'),
      'Scope strictly to the new runtime workspace.'
    )
    click(container.querySelector('[aria-label="Save"]'))

    // Returns to review sheet with updated comment; delete item #0.
    expect(container.querySelector('[data-testid="annotations-review-sheet"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="annotation-item-1"]')?.textContent).toContain(
      'Scope strictly to the new runtime workspace.'
    )
    click(container.querySelector('[data-testid="annotation-delete-0"]'))
    expect(container.querySelectorAll('[data-testid^="annotation-item-"]')).toHaveLength(1)

    // Add optional prose in main composer and click Send all (1).
    act(() => {
      setMobileNativeChatDraftText('host\0wt\0tab-e2e', 'Please update this:')
    })
    await act(async () => {
      click(container.querySelector('[data-testid="annotations-sheet-send-all"]'))
    })

    expect(onSend).toHaveBeenCalledTimes(1)
    expect(sent[0]?.text).toBe(
      [
        'Please update this:',
        '> affects all workspaces',
        'Scope strictly to the new runtime workspace.'
      ].join('\n\n')
    )
    expect(sent[0]?.intent?.annotations?.composerText).toBe('Please update this:')
    expect(readMobileNativeChatDraftInputs('host\0wt\0tab-e2e').annotations).toHaveLength(0)
    expect(container.querySelector('[data-testid="annotations-tray-tab"]')).toBeNull()
  })

  it('exempts slash commands and queued-edit mode from consuming or showing pending annotations', async () => {
    const scope = 'host\0wt\0tab-command'
    const onSend = vi.fn(async () => true)
    const { container } = mountComposer({ scope, onSend })

    // Create one annotation first.
    selectTextIn(container.querySelector('[data-testid="passage-1"]')!)
    click(container.querySelector('[data-testid="selection-comment-button"]'))
    setTextareaValue(
      container.querySelector('[data-testid="annotation-editor-input"]'),
      'Keep this note.'
    )
    click(container.querySelector('[aria-label="Save"]'))
    expect(readMobileNativeChatDraftInputs(scope).annotations).toHaveLength(1)

    // Type /compact and press the main Send button -> annotation must NOT be attached or consumed.
    act(() => {
      setMobileNativeChatDraftText(scope, '/compact')
    })
    await act(async () => {
      click(container.querySelector('[aria-label="Send message"]'))
    })

    expect(onSend).toHaveBeenCalledTimes(1)
    expect(onSend).toHaveBeenCalledWith('/compact')
    expect(readMobileNativeChatDraftInputs(scope).annotations).toHaveLength(1)

    // Queued-edit composer must neither render the tray nor attach annotations.
    const editSend = vi.fn(async () => true)
    const editMount = mountComposer({
      scope,
      onSend: editSend,
      initialText: 'Edited queued message',
      editSession: { cancel: vi.fn(), refuseCommand: () => false, locked: false }
    })
    expect(editMount.container.querySelector('[data-testid="annotations-tray-tab"]')).toBeNull()
  })

  it('preserves annotations on rejected send and restores cleanly on in-flight return without duplicating Markdown into composerText', async () => {
    const scope = 'host\0wt\0tab-rollback'
    const onSend = vi.fn(async () => false)
    const { container } = mountComposer({ scope, onSend, initialText: 'Keep my prose' })

    selectTextIn(container.querySelector('[data-testid="passage-1"]')!)
    click(container.querySelector('[data-testid="selection-comment-button"]'))
    setTextareaValue(
      container.querySelector('[data-testid="annotation-editor-input"]'),
      'Do not lose this comment.'
    )
    click(container.querySelector('[aria-label="Save"]'))

    await act(async () => {
      click(container.querySelector('[data-testid="annotations-tray-send-all"]'))
    })

    // Rejected send leaves both original prose and annotation intact.
    expect(onSend).toHaveBeenCalledTimes(1)
    expect(readMobileNativeChatDraftText(scope)).toBe('Keep my prose')
    const notes = readMobileNativeChatDraftInputs(scope).annotations
    expect(notes).toHaveLength(1)

    // Simulate an in-flight send returned after disconnect/reopen: prose restores raw, not expanded Markdown.
    const inFlightId = beginMobileNativeChatInFlightSend(
      {
        draftKey: scope,
        draftDestination: mobileNativeChatDraftDestination(scope),
        draftEditGeneration: 0,
        pendingKey: null,
        normalizedText:
          'Keep my prose\n\n> safe to run during deployment\n\nDo not lose this comment.',
        boundary: { afterMessageId: null, afterMessageTimestamp: null },
        sentAt: 1_000
      },
      'structured',
      'Keep my prose\n\n> safe to run during deployment\n\nDo not lose this comment.',
      {
        intent: {
          annotations: { items: notes, composerText: 'Keep my prose' }
        }
      }
    )
    act(() => {
      setMobileNativeChatDraftText(scope, '')
      returnMobileNativeChatInFlightSend(inFlightId!)
    })

    expect(readMobileNativeChatDraftText(scope)).toBe('Keep my prose')
    expect(readMobileNativeChatDraftInputs(scope).annotations).toHaveLength(1)
    expect(readMobileNativeChatDraftInputs(scope).annotations[0]?.comment).toBe(
      'Do not lose this comment.'
    )
  })

  it('proves the main composer focus spy is live (Quote focuses main input while Comment does not)', () => {
    const scope = 'host\0wt\0tab-focus-probe'
    const onSend = vi.fn(async () => true)
    const { container, mainFocusSpy } = mountComposer({ scope, onSend })
    const mainInput = container.querySelector('[data-testid="main-composer-input"]')

    selectTextIn(container.querySelector('[data-testid="passage-1"]')!)
    click(container.querySelector('[data-testid="selection-comment-button"]'))
    expect(mainFocusSpy).not.toHaveBeenCalled()
    expect(document.activeElement).not.toBe(mainInput)
    click(container.querySelector('[aria-label="Cancel"]'))

    selectTextIn(container.querySelector('[data-testid="passage-1"]')!)
    click(container.querySelector('[data-testid="selection-quote-button"]'))
    expect(mainFocusSpy).toHaveBeenCalledTimes(1)
    expect(document.activeElement).toBe(mainInput)
  })

  it('strips Unicode hidden characters from quote and comment on create and edit and surfaces the notice', () => {
    const scope = 'host\0wt\0tab-hidden'
    const onSend = vi.fn(async () => true)
    const { container } = mountComposer({ scope, onSend })

    selectTextIn(container.querySelector('[data-testid="passage-hidden"]')!)
    click(container.querySelector('[data-testid="selection-comment-button"]'))

    // Hidden Unicode tags in the selected quote are stripped and reported immediately.
    expect(
      container.querySelector('[data-testid="annotation-editor-quote"]')?.textContent
    ).toContain('hidden  passage')
    expect(container.querySelector('[data-testid="hidden-characters-tab"]')).not.toBeNull()

    setTextareaValue(
      container.querySelector('[data-testid="annotation-editor-input"]'),
      'Verify\u200B this\u202E comment'
    )
    click(container.querySelector('[aria-label="Save"]'))

    const created = readMobileNativeChatDraftInputs(scope).annotations[0]
    expect(created?.quote).toBe('hidden  passage')
    expect(created?.comment).toBe('Verify this comment')
    expect(container.querySelector('[data-testid="hidden-characters-tab"]')?.textContent).toContain(
      'hidden characters removed'
    )

    // Dismiss notice, then edit annotation with new hidden characters and verify notice re-appears.
    click(container.querySelector('[aria-label="Dismiss"]'))
    expect(container.querySelector('[data-testid="hidden-characters-tab"]')).toBeNull()

    click(container.querySelector('[data-testid="annotations-tray-open"]'))
    click(container.querySelector('[data-testid="annotation-edit-0"]'))
    setTextareaValue(
      container.querySelector('[data-testid="annotation-editor-input"]'),
      'Edited\u{E0061} comment'
    )
    click(container.querySelector('[aria-label="Save"]'))

    expect(readMobileNativeChatDraftInputs(scope).annotations[0]?.comment).toBe('Edited comment')
    expect(container.querySelector('[data-testid="hidden-characters-tab"]')).not.toBeNull()
  })

  it('coordinates Review -> Edit -> Cancel and Review -> Edit -> Save transitions cleanly', () => {
    const scope = 'host\0wt\0tab-drawer-switch'
    const onSend = vi.fn(async () => true)
    const { container } = mountComposer({ scope, onSend })

    selectTextIn(container.querySelector('[data-testid="passage-1"]')!)
    click(container.querySelector('[data-testid="selection-comment-button"]'))
    setTextareaValue(
      container.querySelector('[data-testid="annotation-editor-input"]'),
      'Initial note'
    )
    click(container.querySelector('[aria-label="Save"]'))

    // Review -> Edit -> Cancel returns to Review with original comment unchanged.
    click(container.querySelector('[data-testid="annotations-tray-open"]'))
    expect(container.querySelector('[data-testid="annotations-review-sheet"]')).not.toBeNull()
    click(container.querySelector('[data-testid="annotation-edit-0"]'))
    expect(container.querySelector('[data-testid="annotation-editor-sheet"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="annotations-review-sheet"]')).toBeNull()
    setTextareaValue(
      container.querySelector('[data-testid="annotation-editor-input"]'),
      'Discarded edit'
    )
    click(container.querySelector('[aria-label="Cancel"]'))
    expect(container.querySelector('[data-testid="annotation-editor-sheet"]')).toBeNull()
    expect(container.querySelector('[data-testid="annotations-review-sheet"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="annotation-item-0"]')?.textContent).toContain(
      'Initial note'
    )

    // Review -> Edit -> Save returns to Review with updated comment.
    click(container.querySelector('[data-testid="annotation-edit-0"]'))
    setTextareaValue(
      container.querySelector('[data-testid="annotation-editor-input"]'),
      'Saved edit'
    )
    click(container.querySelector('[aria-label="Save"]'))
    expect(container.querySelector('[data-testid="annotation-editor-sheet"]')).toBeNull()
    expect(container.querySelector('[data-testid="annotations-review-sheet"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="annotation-item-0"]')?.textContent).toContain(
      'Saved edit'
    )
  })

  it('preserves annotations when the send bridge reports unknown delivery outcome even if onSend resolves true', async () => {
    const scope = 'host\0wt\0tab-unknown-outcome'
    const onSend = vi.fn(async (_text: string, intent?: MobileNativeChatSendIntent) => {
      intent?.onOutcome?.('unknown')
      return true
    })
    const { container } = mountComposer({ scope, onSend })

    selectTextIn(container.querySelector('[data-testid="passage-1"]')!)
    click(container.querySelector('[data-testid="selection-comment-button"]'))
    setTextareaValue(
      container.querySelector('[data-testid="annotation-editor-input"]'),
      'Must survive unknown host command'
    )
    click(container.querySelector('[aria-label="Save"]'))

    await act(async () => {
      click(container.querySelector('[data-testid="annotations-tray-send-all"]'))
    })

    expect(onSend).toHaveBeenCalledTimes(1)
    expect(readMobileNativeChatDraftInputs(scope).annotations).toHaveLength(1)
    expect(readMobileNativeChatDraftInputs(scope).annotations[0]?.comment).toBe(
      'Must survive unknown host command'
    )
  })

  it('keeps the comment input focused across Review -> Edit even if a sibling hide calls Keyboard.dismiss()', () => {
    const scope = 'host\0wt\0tab-review-edit-focus'
    const onSend = vi.fn(async () => true)
    const { container } = mountComposer({ scope, onSend })

    selectTextIn(container.querySelector('[data-testid="passage-1"]')!)
    click(container.querySelector('[data-testid="selection-comment-button"]'))
    const createInput = container.querySelector('[data-testid="annotation-editor-input"]')
    expect(document.activeElement).toBe(createInput)
    setTextareaValue(createInput, 'Original note')
    click(container.querySelector('[aria-label="Save"]'))

    click(container.querySelector('[data-testid="annotations-tray-open"]'))
    keyboardDismiss.mockClear()

    // Capture the next-frame focus callback so we can simulate iOS Keyboard.dismiss() firing mid-transition.
    const queuedFrames: FrameRequestCallback[] = []
    const rafSpy = vi
      .spyOn(globalThis, 'requestAnimationFrame')
      .mockImplementation((cb: FrameRequestCallback) => {
        queuedFrames.push(cb)
        return queuedFrames.length
      })
    const cafSpy = vi.spyOn(globalThis, 'cancelAnimationFrame').mockImplementation(() => undefined)
    try {
      click(container.querySelector('[data-testid="annotation-edit-0"]'))
      // Review drawer closing for Edit must not trigger Keyboard.dismiss().
      expect(keyboardDismiss).not.toHaveBeenCalled()
      const editInput = container.querySelector('[data-testid="annotation-editor-input"]')
      expect(editInput).not.toBeNull()
      expect(document.activeElement).toBe(editInput)

      // Even if a hide effect or iOS transition calls Keyboard.dismiss() on the same beat, the next-frame focus restores focus.
      act(() => {
        keyboardDismiss()
      })
      expect(document.activeElement).not.toBe(editInput)
      act(() => {
        while (queuedFrames.length > 0) {
          queuedFrames.shift()?.(0)
        }
      })
      expect(document.activeElement).toBe(editInput)

      // Cancel / Save still dismisses keyboard normally.
      keyboardDismiss.mockClear()
      click(container.querySelector('[aria-label="Cancel"]'))
      expect(keyboardDismiss).toHaveBeenCalled()
    } finally {
      rafSpy.mockRestore()
      cafSpy.mockRestore()
    }
  })
})
