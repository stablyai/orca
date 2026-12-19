// @vitest-environment happy-dom

import React, { useRef } from 'react'
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { getNativeAudioTarget } from '../../../dictation/native-audio-target'
import type { NativeChatStructuredComposerTransport } from '../submit/native-chat-structured-composer-transport'
import { useNativeChatDictation } from './use-native-chat-dictation'

afterEach(() => {
  cleanup()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

function makeTransport(audioModel: string | undefined): NativeChatStructuredComposerTransport {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the dictation fields are read by the hook.
  return {
    runtime: 'local',
    sessionId: 'session-1',
    audioModel,
    send: vi.fn(() => true),
    onError: vi.fn()
  } as unknown as NativeChatStructuredComposerTransport
}

function Harness({ audioModel }: { audioModel: string | undefined }): React.JSX.Element {
  const rootRef = useRef<HTMLDivElement | null>(null)
  const textareaRef = useRef<{ focus: () => void } | null>(null)
  const transport = makeTransport(audioModel)
  useNativeChatDictation(textareaRef, false, rootRef, transport)
  return <div ref={rootRef} data-testid="composer-root" />
}

describe('useNativeChatDictation', () => {
  it('keeps the registered native audio target alive when switching between supported models', () => {
    useAppStore.setState({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only settings.voice is read by useNativeChatDictation.
      settings: {
        voice: {
          enabled: true,
          preferNativeAudio: true
        }
      } as NonNullable<ReturnType<typeof useAppStore.getState>['settings']>
    })
    const { getByTestId, rerender } = render(<Harness audioModel="codex-audio-a" />)
    const root = getByTestId('composer-root')
    const target = getNativeAudioTarget(root)
    expect(target).toBeDefined()
    expect(target?.lifetime.signal.aborted).toBe(false)

    rerender(<Harness audioModel="codex-audio-b" />)
    expect(target?.lifetime.signal.aborted).toBe(false)
    expect(getNativeAudioTarget(root)).toBe(target)

    rerender(<Harness audioModel={undefined} />)
    expect(target?.lifetime.signal.aborted).toBe(true)
    expect(getNativeAudioTarget(root)).toBeUndefined()
  })
})
