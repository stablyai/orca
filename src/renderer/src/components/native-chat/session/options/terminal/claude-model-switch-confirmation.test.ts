// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import * as terminalData from '@/runtime/hosted-terminals/streams/runtime-terminal-data-subscription'
import * as sidecar from '@/components/terminal-pane/pty-transport/delivery/pty-data-sidecar-subscriptions'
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
  vi.restoreAllMocks()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function delayCompatibility(onSend?: (text: string) => Promise<void> | void) {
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
          await onSend?.(params.text)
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

const dialog = 'Switch model? This conversation is cached for the current model'

function renderModelSwitch(ptyId: string) {
  const hook = renderHook(() =>
    useNativeChatSessionOptionCommand({
      agent: 'claude',
      disabled: false,
      resolveTarget: () => ({ ptyId }),
      readTerminalDraft: () => ''
    })
  )
  const send = () =>
    Promise.resolve(
      hook.result.current.dispatch('/model sonnet', {
        detectAgentInteraction: 'claude-model-switch-confirmation',
        expectedChoiceLabel: 'Sonnet'
      })
    ).catch((error: unknown) => error)
  return { send, unmount: hook.unmount }
}

it('ignores a stale dialog while Enter waits for the paste and sends nothing after timeout', async () => {
  const { ptyId, input, release } = delayCompatibility()
  let output!: (data: string) => void
  let active = false
  vi.spyOn(terminalData, 'subscribeToRuntimeTerminalData').mockImplementation(
    async (_, __, watch) => {
      output = watch
      active = true
      return () => {
        active = false
      }
    }
  )
  const { send, unmount } = renderModelSwitch(ptyId)
  await act(async () => {
    release()
    const result = send()
    await vi.advanceTimersByTimeAsync(0)
    expect(input).toEqual(['/model sonnet'])
    output(dialog)
    await vi.advanceTimersByTimeAsync(5000)
    expect(active).toBe(true)
    expect(input).toEqual(['/model sonnet'])
    await vi.advanceTimersByTimeAsync(6000)
    expect(await result).toEqual({ outcome: 'unknown' })
    expect(active).toBe(false)
    await vi.advanceTimersByTimeAsync(6000)
    expect(input).toEqual(['/model sonnet', '\r'])
  })
  unmount()
})

it('cancels a still-unacknowledged command when a live confirmation times out', async () => {
  const ack = Promise.withResolvers<void>()
  let output!: (data: string) => void
  let responded = false
  const { ptyId, input, release } = delayCompatibility(async (text) => {
    if (text === '\r' && !responded) {
      responded = true
      output(dialog)
      await ack.promise
    }
  })
  vi.spyOn(terminalData, 'subscribeToRuntimeTerminalData').mockImplementation(
    async (_, __, watch) => {
      output = watch
      return () => {}
    }
  )
  const { send, unmount } = renderModelSwitch(ptyId)
  await act(async () => {
    release()
    const result = send()
    await vi.advanceTimersByTimeAsync(11000)
    ack.resolve()
    expect(await result).toBeInstanceOf(Error)
    await vi.advanceTimersByTimeAsync(6000)
    expect(input).toEqual(['/model sonnet', '\r', '\r'])
  })
  unmount()
})

it('never falls back to a direct SSH Enter refused after unmount', async () => {
  vi.useFakeTimers()
  vi.spyOn(sidecar, 'subscribeToPtyData').mockReturnValue(() => {})
  const pending = Promise.withResolvers<boolean>()
  const attempts: string[] = []
  const written: string[] = []
  vi.stubGlobal('api', {
    pty: {
      writeAccepted: async (_: string, data: string) => {
        attempts.push(data)
        return data === '\r' ? pending.promise : false
      },
      write: (_: string, data: string) => written.push(data)
    }
  })
  const { send, unmount } = renderModelSwitch('ssh-pty')
  await act(async () => {
    const result = send()
    await vi.advanceTimersByTimeAsync(6000)
    expect(attempts).toEqual(['/model sonnet', '\r'])
    unmount()
    pending.resolve(false)
    await vi.advanceTimersByTimeAsync(0)
    expect(await result).toBeInstanceOf(Error)
    expect(written[0]).toBe('/model sonnet')
    expect(written).not.toContain('\r')
    expect(written.length).toBe(2)
  })
})

it('observes fast local PTY output emitted before writeAccepted resolves', async () => {
  vi.useFakeTimers()
  let output!: (data: string) => void
  vi.spyOn(sidecar, 'subscribeToPtyData').mockImplementation((_: string, watch) => {
    output = watch
    return () => {}
  })
  const pending = Promise.withResolvers<boolean>()
  const written: string[] = []
  vi.stubGlobal('api', {
    pty: {
      writeAccepted: async (_: string, data: string) => {
        written.push(data)
        if (data === '\r') {
          output('Set model to sonnet\r\n')
          return pending.promise
        }
        return true
      },
      write: (_: string, data: string) => written.push(data)
    }
  })
  const { send, unmount } = renderModelSwitch('local-pty')
  await act(async () => {
    const result = send()
    await vi.advanceTimersByTimeAsync(6000)
    pending.resolve(true)
    expect(await result).toEqual({ outcome: 'applied' })
    expect(written).toEqual(['/model sonnet', '\r'])
  })
  unmount()
})
