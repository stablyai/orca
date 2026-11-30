import { createElement, type RefObject } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import type { TextInputInstance } from 'react-native'
import { setMobileComposerFocused } from '../../composer/drafts/mobile-native-chat-draft-inputs'
import {
  closeMobileNativeChatTabDraft,
  editMobileNativeChatDraft
} from '../../composer/drafts/mobile-native-chat-draft-store'
import { useMobileNativeChatPromptSlot } from './use-mobile-native-chat-prompt-slot'
import { useMobilePromptTypingDeferral } from './use-mobile-prompt-typing-deferral'
import type { MobileChatQuestion } from './mobile-native-chat-question'
import type { MobileChatPermission } from './mobile-native-chat-permission'

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() }
}))
vi.mock('react-native', () => ({
  Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios },
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Text: 'Text',
  View: 'View'
}))
vi.mock('lucide-react-native', () => ({ Timer: 'Timer' }))
vi.mock('./MobileNativeChatPermission', () => ({ MobileNativeChatPermission: 'PermissionCard' }))

let tree: ReactTestRenderer | null = null

afterEach(() => {
  if (tree) {
    const mounted = tree
    act(() => mounted.unmount())
    tree = null
  }
  setMobileComposerFocused('scope-1', false)
  closeMobileNativeChatTabDraft('draft-1')
})

it('defers on the exact render a prompt arrives while composing, expands on demand, and resets for the next prompt', () => {
  const snapshots: boolean[] = []
  let latest = { deferred: false, expand: () => {}, expandPrompt: (_id: string) => {} }
  function Harness({ promptId, active }: { promptId: string | null; active: boolean }) {
    latest = useMobilePromptTypingDeferral(promptId, active)
    snapshots.push(latest.deferred)
    return null
  }
  act(() => {
    tree = create(createElement(Harness, { promptId: null, active: true }))
  })
  expect(latest.deferred).toBe(false)

  snapshots.length = 0
  act(() => tree!.update(createElement(Harness, { promptId: 'q1', active: true })))
  expect(snapshots).not.toContain(false)
  expect(latest.deferred).toBe(true)

  const staleExpand = latest.expand
  act(() => latest.expand())
  expect(latest.deferred).toBe(false)
  act(() => tree!.update(createElement(Harness, { promptId: 'q1', active: true })))
  expect(latest.deferred).toBe(false)

  act(() => tree!.update(createElement(Harness, { promptId: null, active: false })))
  act(() => tree!.update(createElement(Harness, { promptId: 'q2', active: false })))
  expect(latest.deferred).toBe(false)

  act(() => tree!.update(createElement(Harness, { promptId: 'q2', active: true })))
  expect(latest.deferred).toBe(false)
  snapshots.length = 0
  act(() => tree!.update(createElement(Harness, { promptId: 'q3', active: true })))
  expect(snapshots).not.toContain(false)
  expect(latest.deferred).toBe(true)
  // A stale expand from q1 must not corrupt q3's deferral state.
  act(() => staleExpand())
  expect(latest.deferred).toBe(true)
})

it('defers while typing with zero keystroke rerenders, clears focus on expand, and opens idle prompts immediately', () => {
  const blur = vi.fn()
  const inputRef: RefObject<Pick<TextInputInstance, 'blur'> | null> = { current: { blur } }
  const question: MobileChatQuestion = {
    question: 'Which database should we use?',
    prompt: { itemId: 'item-1', expectedRevision: 1 },
    options: ['Postgres', 'SQLite'],
    multiSelect: false,
    optionTokens: [null, null]
  }
  const permission: MobileChatPermission = {
    title: 'Run bash command?',
    prompt: { itemId: 'perm-1', expectedRevision: 1 },
    options: [{ label: 'Allow', send: 'allow' }]
  }
  let renders = 0
  let slot!: ReturnType<typeof useMobileNativeChatPromptSlot>
  function Harness({ q, p }: { q?: MobileChatQuestion | null; p?: MobileChatPermission | null }) {
    renders += 1
    slot = useMobileNativeChatPromptSlot(
      {
        sendSurfaceId: 'surface-1',
        composerScopeKey: 'scope-1',
        draftKey: 'draft-1',
        hasAttachments: false
      },
      { askRequiresTerminal: false, question: q, permission: p },
      {},
      inputRef
    )
    return null
  }

  act(() => {
    tree = create(createElement(Harness, {}))
  })
  act(() => {
    setMobileComposerFocused('scope-1', true)
    editMobileNativeChatDraft('draft-1', 'h')
  })
  const afterFirstChar = renders
  act(() => {
    editMobileNativeChatDraft('draft-1', 'he')
    editMobileNativeChatDraft('draft-1', 'hello world')
  })
  expect(renders).toBe(afterFirstChar)

  act(() => tree!.update(createElement(Harness, { q: question })))
  expect(slot.promptShown).toBe(false)
  expect(slot.promptOwnsInput).toBe(false)
  expect(slot.collapsed?.title).toBe('Which database should we use?')
  expect(slot.collapsed?.holdsInput).toBeUndefined()
  expect(blur).not.toHaveBeenCalled()

  // Expanding clears focus even if hiding the composer drops native/web onBlur.
  act(() => slot.collapsed!.expand())
  expect(slot.promptShown).toBe(true)
  expect(slot.promptOwnsInput).toBe(true)
  expect(slot.collapsed).toBeNull()
  expect(blur).toHaveBeenCalledTimes(1)

  // A revision bump on the same durable itemId keeps the expanded card open despite the kept draft.
  act(() =>
    tree!.update(
      createElement(Harness, {
        q: { ...question, prompt: { itemId: 'item-1', expectedRevision: 2 } }
      })
    )
  )
  expect(slot.promptShown).toBe(true)

  // Once the draft clears (with no synthetic onBlur called), the next approval opens immediately.
  act(() => {
    editMobileNativeChatDraft('draft-1', '')
    tree!.update(createElement(Harness, {}))
  })
  act(() => tree!.update(createElement(Harness, { p: permission })))
  expect(slot.promptShown).toBe(true)
  expect(slot.promptOwnsInput).toBe(true)
  expect(slot.collapsed).toBeNull()
})
