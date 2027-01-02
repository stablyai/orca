// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { createElement, useRef } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AGENT_TUI_CLEAR_INPUT_MAX } from '#shared/agent-launch/startup/agent-tui-input-clear'
import {
  MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION,
  RUNTIME_PROTOCOL_VERSION
} from '#shared/remote-runtime/protocol/protocol-version'
import { toRemoteRuntimePtyId } from '#shared/remote-runtime/remote-runtime-pty-id'
import {
  canClearFocusedNativeChat,
  clearFocusedNativeChat
} from '@/store/native-chat/mounted-composers/native-chat-clear-target'
import { useStructuredNativeChatClearAction } from '../../pane/actions/use-structured-native-chat-clear-action'
import type { NativeChatSendHandle } from '../../session/terminal/send/native-chat-runtime-send'
import type { NativeChatStructuredComposerTransport } from './native-chat-structured-composer-transport'
import {
  dispatchNativeChatPtyClear,
  useNativeChatPtyClearTarget,
  usePublishNativeChatPtyClearTarget,
  type BindNativeChatPtyClearTarget
} from './native-chat-pty-clear-command'

const REMOTE_PTY = toRemoteRuntimePtyId('terminal', 'server')
const RUNTIME_STATUS = {
  runtimeId: 'server',
  runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION,
  minCompatibleRuntimeClientVersion: MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION
}

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('terminal-backed Native Chat /clear registration and dispatch', () => {
  it('registers the PTY pane clear target on initial mount when parent surface owns the root ref', () => {
    vi.stubGlobal('api', {
      pty: {
        onReconnected: () => () => {},
        writeAccepted: vi.fn(async () => true)
      }
    })
    const trackPendingSend = vi.fn()
    const onCommandSent = vi.fn()
    const onSubmitted = vi.fn()

    function ComposerChild({
      bindPtyClearTarget,
      enabled
    }: {
      bindPtyClearTarget: BindNativeChatPtyClearTarget
      enabled: boolean
    }) {
      usePublishNativeChatPtyClearTarget(bindPtyClearTarget, enabled, {
        agent: 'claude',
        disabled: false,
        held: false,
        isWorking: false,
        isDispatchingSessionOption: false,
        resolveTarget: () => ({ ptyId: 'local-pty' }),
        trackPendingSend,
        onCommandSent,
        onSubmitted
      })
      return createElement('textarea', { 'data-testid': 'composer-input' })
    }

    function ResolvedViewParent({
      isActive,
      composerEnabled,
      showComposer
    }: {
      isActive: boolean
      composerEnabled: boolean
      showComposer: boolean
    }) {
      const rootRef = useRef<HTMLDivElement>(null)
      const bindPtyClearTarget = useNativeChatPtyClearTarget(rootRef, isActive)
      return createElement(
        'div',
        { ref: rootRef, 'data-native-chat-root': 'true', tabIndex: -1 },
        showComposer
          ? createElement(ComposerChild, { bindPtyClearTarget, enabled: composerEnabled })
          : null
      )
    }

    const view = render(
      createElement(ResolvedViewParent, {
        isActive: true,
        composerEnabled: true,
        showComposer: true
      })
    )
    const input = view.getByTestId('composer-input')
    input.focus()

    expect(canClearFocusedNativeChat()).toBe(true)
    expect(clearFocusedNativeChat()).toBe(true)
    expect(onCommandSent).toHaveBeenCalledTimes(1)
    expect(onCommandSent.mock.calls[0]?.[0]).toBe('/clear')

    view.rerender(
      createElement(ResolvedViewParent, {
        isActive: false,
        composerEnabled: true,
        showComposer: true
      })
    )
    expect(canClearFocusedNativeChat()).toBe(false)

    view.rerender(
      createElement(ResolvedViewParent, {
        isActive: true,
        composerEnabled: false,
        showComposer: true
      })
    )
    expect(canClearFocusedNativeChat()).toBe(false)

    view.rerender(
      createElement(ResolvedViewParent, {
        isActive: true,
        composerEnabled: true,
        showComposer: false
      })
    )
    expect(canClearFocusedNativeChat()).toBe(false)

    view.unmount()
    expect(canClearFocusedNativeChat()).toBe(false)
  })

  it('registers the structured pane clear target on initial mount and unregisters on unmount', async () => {
    const dispatchCommand = vi.fn(async () => ({ handled: true, accepted: true, error: null }))
    const onError = vi.fn()
    const onSubmitted = vi.fn()
    const transport: NativeChatStructuredComposerTransport = {
      capturePresentation: () => () => true,
      conversationCommands: ['clear'],
      send: () => true,
      dispatchCommand,
      optionsSurface: {
        getSnapshot: () => [],
        subscribe: () => () => {},
        setOption: async () => ({ snapshot: [] }),
        invokeAction: async () => ({ snapshot: [] })
      },
      optionSnapshot: [],
      onError,
      onSubmitted,
      runtime: 'local',
      runtimeEnvironmentId: null,
      sessionId: 'session-1'
    }

    function StructuredParent() {
      const rootRef = useRef<HTMLDivElement>(null)
      useStructuredNativeChatClearAction({
        rootRef,
        isActive: true,
        composerShown: true,
        unavailable: false,
        botFirstScreen: false,
        agent: 'claude',
        canClearConversation: () => true,
        transport
      })
      return createElement(
        'div',
        { ref: rootRef, 'data-native-chat-root': 'true', tabIndex: -1 },
        createElement('textarea', { 'data-testid': 'structured-input' })
      )
    }

    const view = render(createElement(StructuredParent))
    view.getByTestId('structured-input').focus()

    expect(canClearFocusedNativeChat()).toBe(true)
    expect(clearFocusedNativeChat()).toBe(true)
    expect(onSubmitted).toHaveBeenCalledTimes(1)
    expect(dispatchCommand).toHaveBeenCalledWith('/clear')

    view.unmount()
    expect(canClearFocusedNativeChat()).toBe(false)
  })

  it('clears the full input line before and after the cursor when dispatching Codex PTY /clear', async () => {
    vi.useFakeTimers()
    const writes: string[] = []
    vi.stubGlobal('api', {
      pty: {
        onReconnected: () => () => {},
        writeAccepted: vi.fn(async (_ptyId: string, data: string) => {
          writes.push(data)
          return true
        })
      }
    })

    let sentDelivery: NativeChatSendHandle | undefined
    const dispatched = dispatchNativeChatPtyClear({
      agent: 'codex',
      isActive: true,
      disabled: false,
      held: false,
      isWorking: false,
      isDispatchingSessionOption: false,
      resolveTarget: () => ({ ptyId: 'local-codex-pty' }),
      trackPendingSend: () => {},
      onCommandSent: (_command, delivery) => {
        sentDelivery = delivery
      }
    })

    expect(dispatched).toBe(true)
    await vi.advanceTimersByTimeAsync(1_000)
    await expect(sentDelivery?.outcome).resolves.toBe('submitted')
    expect(writes[0]).toBe(AGENT_TUI_CLEAR_INPUT_MAX)
    expect(writes.slice(1)).toEqual(['\x15', '/', 'c', 'l', 'e', 'a', 'r', '\r'])
  })

  it('uses observed writes on remote PTY /clear so a refused body write does not record /clear', async () => {
    vi.useFakeTimers()
    const sentTexts: string[] = []
    let sendCount = 0
    vi.stubGlobal('api', {
      runtimeEnvironments: {
        getStatus: async () => ({
          ok: true,
          result: RUNTIME_STATUS,
          _meta: { runtimeId: 'server' }
        }),
        call: async ({ method, params }: { method: string; params?: { text?: string } }) => {
          if (method === 'terminal.send') {
            sendCount += 1
            sentTexts.push(params?.text ?? '')
            // Initial pre-clear succeeds; /clear command body is refused by the remote host.
            return {
              ok: true,
              result: { send: { accepted: sendCount === 1 } },
              _meta: { runtimeId: 'server' }
            }
          }
          return {
            ok: true,
            result: method === 'terminal.submitInput' ? { input: '\r' } : RUNTIME_STATUS,
            _meta: { runtimeId: 'server' }
          }
        }
      }
    })

    let sentDelivery: NativeChatSendHandle | undefined
    const recordedCommands: string[] = []
    const onWriteRejected = vi.fn()
    const dispatched = dispatchNativeChatPtyClear({
      agent: 'claude',
      isActive: true,
      disabled: false,
      held: false,
      isWorking: false,
      isDispatchingSessionOption: false,
      resolveTarget: () => ({ ptyId: REMOTE_PTY }),
      trackPendingSend: () => {},
      onCommandSent: (command, delivery) => {
        sentDelivery = delivery
        void delivery.outcome?.then((outcome) => {
          if (outcome === 'submitted') {
            recordedCommands.push(command)
          }
        })
      },
      onWriteRejected
    })

    expect(dispatched).toBe(true)
    await vi.advanceTimersByTimeAsync(1_000)
    await expect(sentDelivery?.outcome).resolves.toBe('not-submitted')
    expect(recordedCommands).toEqual([])
    expect(onWriteRejected).toHaveBeenCalledTimes(1)
    expect(sentTexts[0]).toBe(AGENT_TUI_CLEAR_INPUT_MAX)
    expect(sentTexts[1]).toContain('/clear')
    expect(sentTexts).toHaveLength(2)
  })

  it('clears full input and reports refusal on remote Codex PTY /clear without recording /clear', async () => {
    vi.useFakeTimers()
    const sentTexts: string[] = []
    let sendCount = 0
    vi.stubGlobal('api', {
      runtimeEnvironments: {
        getStatus: async () => ({
          ok: true,
          result: RUNTIME_STATUS,
          _meta: { runtimeId: 'server' }
        }),
        call: async ({ method, params }: { method: string; params?: { text?: string } }) => {
          if (method === 'terminal.send') {
            sendCount += 1
            sentTexts.push(params?.text ?? '')
            // Initial AGENT_TUI_CLEAR_INPUT_MAX succeeds; subsequent typed command key is refused.
            return {
              ok: true,
              result: { send: { accepted: sendCount === 1 } },
              _meta: { runtimeId: 'server' }
            }
          }
          return {
            ok: true,
            result: method === 'terminal.submitInput' ? { input: '\r' } : RUNTIME_STATUS,
            _meta: { runtimeId: 'server' }
          }
        }
      }
    })

    let sentDelivery: NativeChatSendHandle | undefined
    const recordedCommands: string[] = []
    const onWriteRejected = vi.fn()
    const dispatched = dispatchNativeChatPtyClear({
      agent: 'codex',
      isActive: true,
      disabled: false,
      held: false,
      isWorking: false,
      isDispatchingSessionOption: false,
      resolveTarget: () => ({ ptyId: REMOTE_PTY }),
      trackPendingSend: () => {},
      onCommandSent: (command, delivery) => {
        sentDelivery = delivery
        void delivery.outcome?.then((outcome) => {
          if (outcome === 'submitted') {
            recordedCommands.push(command)
          }
        })
      },
      onWriteRejected
    })

    expect(dispatched).toBe(true)
    await vi.advanceTimersByTimeAsync(1_000)
    await expect(sentDelivery?.outcome).resolves.toBe('not-submitted')
    expect(recordedCommands).toEqual([])
    expect(onWriteRejected).toHaveBeenCalledTimes(1)
    expect(sentTexts[0]).toBe(AGENT_TUI_CLEAR_INPUT_MAX)
  })
})
