// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useNativeChatSessionOptionCommand } from './use-native-chat-session-option-command'
import { toRemoteRuntimePtyId } from '../../../../../../../shared/remote-runtime/remote-runtime-pty-id'
import {
  MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION,
  RUNTIME_PROTOCOL_VERSION
} from '../../../../../../../shared/remote-runtime/protocol/protocol-version'
import { clearRuntimeCompatibilityCache } from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { createClaudeModelSwitchConfirmationObserver } from './claude-model-switch-confirmation'

afterEach(() => {
  clearRuntimeCompatibilityCache('server')
  replaceRuntimeEnvironmentRevisions([])
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function delayCompatibility() {
  vi.useFakeTimers()
  replaceRuntimeEnvironmentRevisions([{ id: 'server', createdAt: 1 }])
  const probe = Promise.withResolvers<void>()
  const input: string[] = []
  const checking = Promise.withResolvers<void>()
  vi.stubGlobal('api', {
    runtimeEnvironments: {
      call: async ({ method, params }: { method: string; params: { text: string } }) => {
        if (method === 'terminal.send') {
          input.push(params.text)
          return { ok: true, result: { send: { accepted: true } } }
        }
        checking.resolve()
        await probe.promise
        return {
          ok: true,
          result: {
            runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION,
            minCompatibleRuntimeClientVersion: MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION
          }
        }
      }
    }
  })
  return {
    ptyId: toRemoteRuntimePtyId('term_123', 'server'),
    input,
    checking: checking.promise,
    release: probe.resolve
  }
}

it('drops an option command still awaiting compatibility when the composer unmounts', async () => {
  const { ptyId, input, checking, release } = delayCompatibility()
  const { result, unmount } = renderHook(() =>
    useNativeChatSessionOptionCommand({
      agent: 'claude',
      disabled: false,
      resolveTarget: () => ({ ptyId }),
      readTerminalDraft: () => ''
    })
  )
  await act(async () => {
    const dispatch = Promise.resolve(result.current.dispatch('/model sonnet')).catch(
      (error: unknown) => error
    )
    await checking
    unmount()
    release()
    await vi.advanceTimersByTimeAsync(0)
    expect(await dispatch).toBeInstanceOf(Error)
    expect(input).toEqual([])
  })
})

it.each(['timeout', 'dispose', 'active'])(
  'gates a delayed Claude Enter on observer lifetime (%s)',
  async (state) => {
    const { ptyId, input, checking, release } = delayCompatibility()
    let output!: (data: string) => void
    const observer = createClaudeModelSwitchConfirmationObserver({
      ptyId,
      expectedModelLabel: 'Sonnet',
      subscribeToData(watcher) {
        output = watcher
        return () => {}
      },
      timeoutMs: 100
    })
    expect(await observer.ready).toBe(true)
    observer.arm()
    observer.startDetection()
    output('Switch model? This conversation is cached for the current model')
    await checking
    if (state === 'timeout') {
      await vi.advanceTimersByTimeAsync(100)
    } else if (state === 'dispose') {
      observer.dispose()
    }
    if (state !== 'active') {
      expect(await observer.result).toBe('unknown')
    }
    release()
    await vi.advanceTimersByTimeAsync(0)
    expect(input).toEqual(state === 'active' ? ['\r'] : [])
    observer.dispose()
  }
)
