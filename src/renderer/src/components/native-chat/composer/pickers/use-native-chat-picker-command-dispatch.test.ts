// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentType } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import type { NativeChatPickerItem } from '../../../../../../shared/native-chat/input/composer/native-chat-picker-items'
import { useNativeChatPickerCommandDispatch } from './use-native-chat-picker-command-dispatch'
import type { NativeChatSendHandle } from '../../session/terminal/send/native-chat-runtime-send'

const runtimeSend = vi.hoisted(() => ({
  sendNativeChatMessage: vi.fn((): NativeChatSendHandle => ({
    cancel: () => {},
    settleAfterMs: 0
  })),
  sendNativeChatTypedCommand: vi.fn((): NativeChatSendHandle => ({
    cancel: () => {},
    settleAfterMs: 0
  }))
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
    const onSlashCommand = vi.fn()
    const onCommandSent = vi.fn()
    const hook = renderHook(() =>
      useNativeChatPickerCommandDispatch({
        agent,
        disabled: false,
        isDispatchingSessionOption: false,
        resolveTarget: () => ({ ptyId: 'pty-1' }),
        readTerminalDraft,
        onSlashCommand,
        onCommandSent,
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
    return {
      dispatch: hook.result.current,
      setDraft,
      setNotice,
      trackPendingSend,
      onSlashCommand,
      onCommandSent
    }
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

  const flushOutcome = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

  it('records no marker and shows the unsent-input notice when the queued writer refuses a preserved mouse command', async () => {
    runtimeSend.sendNativeChatTypedCommand.mockReturnValueOnce({
      cancel: () => {},
      settleAfterMs: 0,
      outcome: Promise.resolve('not-submitted')
    })
    const { dispatch, onSlashCommand, onCommandSent, setNotice } = dispatchFor('codex', () => '')

    dispatch(clearItem, { preserveTerminalInput: true })
    await flushOutcome()

    expect(onSlashCommand).not.toHaveBeenCalled()
    expect(onCommandSent).not.toHaveBeenCalled()
    expect(setNotice).toHaveBeenCalledWith(expect.stringContaining('unsent input'))
  })

  it('records no marker for an uncertain preserved delivery', async () => {
    runtimeSend.sendNativeChatMessage.mockReturnValueOnce({
      cancel: () => {},
      settleAfterMs: 0,
      outcome: Promise.resolve('uncertain')
    })
    const { dispatch, onSlashCommand, onCommandSent, setNotice } = dispatchFor('claude', () => '')

    dispatch(clearItem, { preserveTerminalInput: true })
    await flushOutcome()

    expect(onSlashCommand).not.toHaveBeenCalled()
    expect(onCommandSent).not.toHaveBeenCalled()
    expect(setNotice).not.toHaveBeenCalledWith(expect.stringContaining('unsent input'))
  })

  it('records the marker only after a preserved mouse command is submitted', async () => {
    const handle: NativeChatSendHandle = {
      cancel: () => {},
      settleAfterMs: 0,
      outcome: Promise.resolve('submitted')
    }
    runtimeSend.sendNativeChatMessage.mockReturnValueOnce(handle)
    const { dispatch, onSlashCommand, onCommandSent } = dispatchFor('claude', () => '')

    dispatch(clearItem, { preserveTerminalInput: true })
    expect(onSlashCommand).not.toHaveBeenCalled()
    await flushOutcome()

    expect(onSlashCommand).toHaveBeenCalledWith('/clear')
    expect(onCommandSent).toHaveBeenCalledWith('/clear', handle)
  })

  it('records the keyboard marker immediately', () => {
    const { dispatch, onSlashCommand, onCommandSent } = dispatchFor('codex', () => '')

    dispatch(clearItem)

    expect(onSlashCommand).toHaveBeenCalledWith('/clear')
    expect(onCommandSent).toHaveBeenCalledWith('/clear', expect.anything())
  })
})
