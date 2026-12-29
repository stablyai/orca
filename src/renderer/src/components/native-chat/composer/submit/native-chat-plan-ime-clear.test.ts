// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { dispatchStructuredAgentSessionComposerCommand } from '#shared/agent-session/view/structured-agent-session-composer'
import type { SessionOptionDescriptor } from '#shared/native-chat/input/native-chat-session-options'
import {
  applyDeferredCompositionClear,
  beginImeComposition,
  type ImeCompositionState
} from '@/lib/text-input/ime/ime-composed-segment'
import {
  createMemoryNativeChatComposerDraftStorage,
  setNativeChatComposerDraftStorageForTests
} from '@/store/native-chat/drafts/native-chat-composer-draft-storage'
import { hydrateNativeChatComposerDrafts } from '@/store/native-chat/drafts/native-chat-composer-draft-load'
import { clearNativeChatComposerDraftsForTests } from '@/store/native-chat/drafts/native-chat-draft-reset'
import { updateNativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import { useNativeChatDraft } from '../../drafts/use-native-chat-draft'
import type { NativeChatStructuredComposerTransport } from './native-chat-structured-composer-transport'
import { useNativeChatStructuredComposerSend } from './use-native-chat-structured-composer-send'

const PLAN_OPTIONS: SessionOptionDescriptor[] = [
  {
    id: 'interactionMode',
    label: 'Mode',
    kind: {
      type: 'select',
      currentValue: 'default',
      choices: [
        { value: 'default', label: 'Default' },
        { value: 'plan', label: 'Plan' }
      ]
    },
    valueSource: 'reported',
    transport: 'agent-session',
    settable: true
  }
]

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

function createHarness(scopeKey: string) {
  const sent: string[] = []
  const modeCalls: ReturnType<typeof deferred<boolean>>[] = []
  let composing = false
  let imeState: ImeCompositionState = { value: '', selection: null, droppedAll: false }
  let fieldValue = ''
  let fieldSelection: [number, number] = [0, 0]

  const transport: NativeChatStructuredComposerTransport = {
    capturePresentation: () => () => true,
    send: (text) => {
      sent.push(text)
      return true
    },
    dispatchCommand: (text) =>
      dispatchStructuredAgentSessionComposerCommand(text, {
        agent: 'codex',
        snapshot: PLAN_OPTIONS,
        invokeAction: async () => true,
        setOption: () => {
          const call = deferred<boolean>()
          modeCalls.push(call)
          return call.promise
        }
      }),
    optionsSurface: {
      getSnapshot: () => PLAN_OPTIONS,
      setOption: vi.fn(),
      invokeAction: vi.fn(),
      subscribe: () => () => {}
    },
    optionSnapshot: PLAN_OPTIONS,
    onError: vi.fn(),
    runtime: 'local',
    sessionId: scopeKey,
    runtimeEnvironmentId: null
  }

  const hook = renderHook(() => {
    const draftState = useNativeChatDraft(scopeKey, () => composing)
    const setDraftWithClearTracking = (value: string) => {
      if (composing && value === '' && fieldValue !== '') {
        imeState.droppedAll = true
      }
      draftState.setDraft(value)
    }
    const send = useNativeChatStructuredComposerSend({
      agent: 'codex',
      draftScopeKey: scopeKey,
      imageAttachments: [],
      structuredTransport: transport,
      isComposing: () => composing,
      classifySend: () => 'chat',
      clearSkillOrigin: vi.fn(),
      setDraft: setDraftWithClearTracking,
      setCaret: vi.fn()
    })
    return { ...draftState, send }
  })

  const element = {
    get value() {
      return fieldValue
    },
    set value(next: string) {
      fieldValue = next
    },
    get selectionStart() {
      return fieldSelection[0]
    },
    get selectionEnd() {
      return fieldSelection[1]
    },
    setSelectionRange(from: number, to: number) {
      fieldSelection = [from, to]
    }
  }

  const writeField = (next: string, caret = next.length) => {
    fieldValue = next
    fieldSelection = [caret, caret]
    act(() => {
      hook.result.current.setDraft(next, { fromEditor: true })
    })
  }

  const startComposition = (
    selectionStart = fieldSelection[0],
    selectionEnd = fieldSelection[1]
  ) => {
    fieldSelection = [selectionStart, selectionEnd]
    imeState = beginImeComposition(scopeKey, element)
    composing = true
  }

  const updateComposition = (next: string, caret = next.length) => {
    fieldValue = next
    fieldSelection = [caret, caret]
    act(() => {
      hook.result.current.setDraft(next, { fromEditor: true })
    })
  }

  const endComposition = (next: string, caret = next.length) => {
    fieldValue = next
    fieldSelection = [caret, caret]
    composing = false
    applyDeferredCompositionClear(scopeKey, imeState, element)
    act(() => {
      hook.result.current.setDraft(fieldValue, { fromEditor: true })
      hook.result.current.flushDraftAppends()
    })
  }

  return {
    sent,
    modeCalls,
    hook,
    writeField,
    startComposition,
    updateComposition,
    endComposition,
    readField: () => ({ value: fieldValue, selection: fieldSelection })
  }
}

describe('delayed /plan mode-switch send clear during IME composition', () => {
  beforeEach(async () => {
    clearNativeChatComposerDraftsForTests()
    setNativeChatComposerDraftStorageForTests(createMemoryNativeChatComposerDraftStorage())
    await hydrateNativeChatComposerDrafts()
  })

  afterEach(() => {
    cleanup()
    clearNativeChatComposerDraftsForTests()
  })

  it('preserves committed text before an active composition when /plan mode switch completes', async () => {
    const scope = 'agent-session:plan-ime-prefix'
    const harness = createHarness(scope)
    updateNativeChatComposerDraft(scope, { text: '/plan 明天' }, 'immediate')
    harness.writeField('/plan 明天')

    const firstSend = harness.hook.result.current.send('/plan 明天')
    expect(harness.modeCalls).toHaveLength(1)

    // User commits "下午" and starts composing "见面" while /plan mode change is pending.
    harness.writeField('/plan 明天下午')
    harness.startComposition()
    harness.updateComposition('/plan 明天下午见')

    await act(async () => {
      harness.modeCalls[0].resolve(true)
      await firstSend
    })

    // User commits "见面" after the first send cleared while composing.
    harness.endComposition('/plan 明天下午见面')
    expect(harness.readField().value).toBe('下午见面')
    expect(harness.hook.result.current.draft).toBe('下午见面')

    await act(async () => {
      await harness.hook.result.current.send(harness.hook.result.current.draft)
    })
    expect(harness.sent).toEqual(['明天', '下午见面'])
  })

  it('preserves plain typed prefix before an active composition when /plan mode switch completes', async () => {
    const scope = 'agent-session:plan-ime-ascii-prefix'
    const harness = createHarness(scope)
    harness.writeField('/plan 明天')

    const firstSend = harness.hook.result.current.send('/plan 明天')
    harness.writeField('/plan 明天123')
    harness.startComposition()
    harness.updateComposition('/plan 明天123见面')

    await act(async () => {
      harness.modeCalls[0].resolve(true)
      await firstSend
    })

    harness.endComposition('/plan 明天123见面')
    expect(harness.readField().value).toBe('123见面')

    await act(async () => {
      await harness.hook.result.current.send(harness.hook.result.current.draft)
    })
    expect(harness.sent).toEqual(['明天', '123见面'])
  })

  it('keeps the composed word in order when composing one character left in pending /plan text', async () => {
    const scope = 'agent-session:plan-ime-mid-caret'
    const harness = createHarness(scope)
    harness.writeField('/plan 明天')

    const firstSend = harness.hook.result.current.send('/plan 明天')
    harness.startComposition(7, 7)
    harness.updateComposition('/plan 明天气天', 9)

    await act(async () => {
      harness.modeCalls[0].resolve(true)
      await firstSend
    })

    harness.endComposition('/plan 明天气天', 9)
    expect(harness.readField().value).toBe('天气')

    await act(async () => {
      await harness.hook.result.current.send(harness.hook.result.current.draft)
    })
    expect(harness.sent).toEqual(['明天', '天气'])
  })

  it('keeps both drafts intact when the mode switch fails during composition', async () => {
    const scope = 'agent-session:plan-ime-rejected'
    const harness = createHarness(scope)
    harness.writeField('/plan 明天')

    const firstSend = harness.hook.result.current.send('/plan 明天')
    harness.writeField('/plan 明天下午')
    harness.startComposition()
    harness.updateComposition('/plan 明天下午见面')

    await act(async () => {
      harness.modeCalls[0].resolve(false)
      expect(await firstSend).toBe(false)
    })

    harness.endComposition('/plan 明天下午见面')
    expect(harness.readField().value).toBe('/plan 明天下午见面')
    expect(harness.sent).toEqual([])
  })
})
