// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentType } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import type { NativeChatPickerItem } from '../../../../../../shared/native-chat/input/composer/native-chat-picker-items'
import { useNativeChatPickerCommandDispatch } from './use-native-chat-picker-command-dispatch'

const runtimeSend = vi.hoisted(() => ({
  sendNativeChatMessage: vi.fn(() => ({ cancel: () => {}, settleAfterMs: 0 })),
  sendNativeChatTypedCommand: vi.fn(() => ({ cancel: () => {}, settleAfterMs: 0 }))
}))
vi.mock('../../session/terminal/send/native-chat-runtime-send', () => ({
  sendNativeChatMessage: runtimeSend.sendNativeChatMessage,
  sendNativeChatTypedCommand: runtimeSend.sendNativeChatTypedCommand
}))
vi.mock('@/components/native-chat/telemetry/native-chat-telemetry', () => ({
  emitNativeChatMessageSent: () => {},
  emitNativeChatPickerItemAccepted: () => {}
}))

type CommandItem = Extract<NativeChatPickerItem, { kind: 'command' }>
const clearItem: CommandItem = {
  kind: 'command',
  id: 'clear',
  name: 'clear',
  token: '/clear',
  skillCollision: false
}

describe('useNativeChatPickerCommandDispatch terminal line guard', () => {
  beforeEach(() => {
    runtimeSend.sendNativeChatMessage.mockClear()
    runtimeSend.sendNativeChatTypedCommand.mockClear()
  })

  function dispatchFor(agent: AgentType, readTerminalDraft?: () => string | null) {
    const setNotice = vi.fn()
    const setDraft = vi.fn()
    const trackPendingSend = vi.fn()
    const hook = renderHook(() =>
      useNativeChatPickerCommandDispatch({
        agent,
        disabled: false,
        isDispatchingSessionOption: false,
        resolveTarget: () => ({ ptyId: 'pty-1' }),
        readTerminalDraft,
        sessionOptionsSurface: null,
        trackPendingSend,
        setDraft,
        setCaret: vi.fn(),
        setActiveSuggestion: vi.fn(),
        clearSkillOrigin: vi.fn(),
        clearImageAttachments: vi.fn(),
        setNotice
      })
    )
    return { dispatch: hook.result.current, setDraft, setNotice, trackPendingSend }
  }

  it('refuses the Codex typed command while the terminal line holds unsent text', () => {
    const { dispatch, setDraft, setNotice, trackPendingSend } = dispatchFor('codex', () => {
      return 'unsent terminal draft'
    })

    dispatch(clearItem)

    expect(runtimeSend.sendNativeChatTypedCommand).not.toHaveBeenCalled()
    expect(runtimeSend.sendNativeChatMessage).not.toHaveBeenCalled()
    expect(trackPendingSend).not.toHaveBeenCalled()
    expect(setDraft).not.toHaveBeenCalled()
    expect(setNotice).toHaveBeenCalledWith(expect.stringContaining('unsent input'))
  })

  it.each([
    ['an empty terminal line', () => ''],
    ['an unreadable terminal line', () => null],
    ['no terminal reader', undefined]
  ])('keyboard-types the Codex command with %s', (_label, readTerminalDraft) => {
    const { dispatch, setNotice } = dispatchFor('codex', readTerminalDraft)

    dispatch(clearItem)

    expect(runtimeSend.sendNativeChatTypedCommand).toHaveBeenCalledWith('pty-1', '/clear')
    expect(setNotice).not.toHaveBeenCalledWith(expect.stringContaining('unsent input'))
  })

  it('keeps the keyboard non-Codex message route when the terminal line holds text', () => {
    const { dispatch } = dispatchFor('claude', () => 'unsent terminal draft')

    dispatch(clearItem)

    expect(runtimeSend.sendNativeChatTypedCommand).not.toHaveBeenCalled()
    expect(runtimeSend.sendNativeChatMessage).toHaveBeenCalledWith('pty-1', '/clear')
  })

  it.each([
    ['readable unsent text', () => 'unsent terminal draft'],
    ['whitespace-only terminal text', () => '   '],
    ['an unreadable terminal line', () => null],
    ['no terminal reader', undefined]
  ] as const)('refuses the mouse command for %s on both PTY kinds', (_label, readTerminalDraft) => {
    for (const agent of ['codex', 'claude'] as const) {
      const { dispatch, setDraft, setNotice, trackPendingSend } = dispatchFor(
        agent,
        readTerminalDraft
      )

      dispatch(clearItem, { preserveTerminalInput: true })

      expect(runtimeSend.sendNativeChatTypedCommand).not.toHaveBeenCalled()
      expect(runtimeSend.sendNativeChatMessage).not.toHaveBeenCalled()
      expect(trackPendingSend).not.toHaveBeenCalled()
      expect(setDraft).not.toHaveBeenCalled()
      expect(setNotice).toHaveBeenCalledWith(expect.stringContaining('unsent input'))
    }
  })

  it('mouse-types the Codex command with the empty-line writer contract', () => {
    const readTerminalDraft = (): string => ''
    const { dispatch } = dispatchFor('codex', readTerminalDraft)

    dispatch(clearItem, { preserveTerminalInput: true })

    expect(runtimeSend.sendNativeChatMessage).not.toHaveBeenCalled()
    expect(runtimeSend.sendNativeChatTypedCommand).toHaveBeenCalledWith('pty-1', '/clear', {
      clearInput: '',
      readInputLine: readTerminalDraft,
      requireEmptyInputLine: true
    })
  })

  it('mouse-sends the Claude command with the empty-line writer contract', () => {
    const readTerminalDraft = (): string => ''
    const { dispatch } = dispatchFor('claude', readTerminalDraft)

    dispatch(clearItem, { preserveTerminalInput: true })

    expect(runtimeSend.sendNativeChatTypedCommand).not.toHaveBeenCalled()
    expect(runtimeSend.sendNativeChatMessage).toHaveBeenCalledWith('pty-1', '/clear', {
      clearInput: '',
      readInputLine: readTerminalDraft,
      requireEmptyInputLine: true
    })
  })
})
