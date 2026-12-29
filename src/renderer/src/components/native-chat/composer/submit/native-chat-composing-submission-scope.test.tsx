// @vitest-environment happy-dom
// One composer serves several drafts in turn, so a send can finish after its draft left the screen.
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearNativeChatComposerDraftsForTests } from '@/store/native-chat/drafts/native-chat-draft-reset'
import { hydrateNativeChatComposerDrafts } from '@/store/native-chat/drafts/native-chat-composer-draft-load'
import {
  createMemoryNativeChatComposerDraftStorage,
  setNativeChatComposerDraftStorageForTests
} from '@/store/native-chat/drafts/native-chat-composer-draft-storage'
import {
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import { useNativeChatDraft } from '../../drafts/use-native-chat-draft'
import type { ImeDeferredSubmission } from '../editor/use-deferred-ime-clear'
import type { NativeChatStructuredComposerTransport } from './native-chat-structured-composer-transport'
import { useNativeChatStructuredComposerSend } from './use-native-chat-structured-composer-send'

vi.mock('@/lib/agent-session/telemetry/native-chat-telemetry', () => ({
  emitNativeChatMessageSent: vi.fn()
}))

const scopeA = 'agent-session:a'
const scopeB = 'agent-session:b'

describe('a send that finishes during a composition', () => {
  beforeEach(async () => {
    localStorage.clear()
    clearNativeChatComposerDraftsForTests()
    setNativeChatComposerDraftStorageForTests(createMemoryNativeChatComposerDraftStorage())
    await hydrateNativeChatComposerDrafts()
  })
  afterEach(() => {
    cleanup()
    clearNativeChatComposerDraftsForTests()
  })

  it('leaves the shown draft’s record alone when another draft’s send finishes late', async () => {
    const admissions: ((accepted: boolean) => void)[] = []
    const transport: NativeChatStructuredComposerTransport = {
      capturePresentation: () => () => true,
      keepDraftUntilAccepted: true,
      send: () => new Promise<boolean>((resolve) => admissions.push(resolve)),
      dispatchCommand: async () => ({ handled: false, accepted: false, error: null }),
      optionsSurface: {
        getSnapshot: () => [],
        setOption: vi.fn(),
        invokeAction: vi.fn(),
        subscribe: () => () => {}
      },
      optionSnapshot: [],
      onError: vi.fn(),
      runtime: 'local',
      sessionId: 'a',
      runtimeEnvironmentId: null
    }
    const composingSubmissionRef: { current: ImeDeferredSubmission | null } = { current: null }
    const hook = renderHook(
      (scope: string) => {
        const draft = useNativeChatDraft(scope, () => true)
        return useNativeChatStructuredComposerSend({
          agent: 'codex',
          draftScopeKey: scope,
          imageAttachments: [],
          structuredTransport: transport,
          isComposing: () => true,
          composingSubmissionRef,
          classifySend: () => 'chat',
          clearSkillOrigin: vi.fn(),
          setDraft: draft.setDraft,
          setCaret: vi.fn()
        })
      },
      { initialProps: scopeA }
    )
    const send = async (scope: string, text: string): Promise<void> => {
      updateNativeChatComposerDraft(scope, { text }, 'immediate')
      await act(async () => {
        void hook.result.current(text, [])
      })
    }
    const admit = async (index: number): Promise<void> => {
      await act(async () => admissions[index]!(true))
    }

    await send(scopeA, 'from A')
    updateNativeChatComposerDraft(scopeA, { text: 'from A, typed since' }, 'immediate')
    hook.rerender(scopeB)
    await send(scopeB, 'from B')
    await admit(1)
    await admit(0)

    expect(composingSubmissionRef.current).toEqual({ scopeKey: scopeB, text: 'from B' })
    expect(readNativeChatComposerDraft(scopeA).text).toBe(', typed since')
  })
})
