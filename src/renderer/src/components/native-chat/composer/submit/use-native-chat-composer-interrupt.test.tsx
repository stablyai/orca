// @vitest-environment happy-dom

import { renderHook } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import { sendRuntimePtyInput } from '@/runtime/hosted-terminals/input/runtime-terminal-input-send'
import { useNativeChatComposerInterrupt } from './use-native-chat-composer-interrupt'

vi.mock('@/runtime/hosted-terminals/input/runtime-terminal-input-send', () => ({
  sendRuntimePtyInput: vi.fn()
}))

const sendInput = vi.mocked(sendRuntimePtyInput)

function setup(args: { mayStop: boolean; onStop?: () => void; inert?: boolean }) {
  const cancelPendingSends = vi.fn()
  const { result } = renderHook(() =>
    useNativeChatComposerInterrupt({
      inert: args.inert,
      cancelPendingSends,
      mayStop: args.mayStop,
      onStop: args.onStop,
      resolveTarget: () => ({ ptyId: 'pty-1' })
    })
  )
  return { interrupt: result.current, cancelPendingSends }
}

beforeEach(() => {
  sendInput.mockClear()
})

it('routes the interrupt to onStop while a turn may be stopped', () => {
  const onStop = vi.fn()
  const { interrupt, cancelPendingSends } = setup({ mayStop: true, onStop })

  interrupt?.()

  expect(cancelPendingSends).toHaveBeenCalledOnce()
  expect(onStop).toHaveBeenCalledOnce()
  expect(sendInput).not.toHaveBeenCalled()
})

it('sends a raw ESC when no stop handler applies', () => {
  const onStop = vi.fn()
  const { interrupt } = setup({ mayStop: false, onStop })

  interrupt?.()

  expect(onStop).not.toHaveBeenCalled()
  expect(sendInput).toHaveBeenCalledWith('pty-1', '\x1b', 'driving')
})

it('stays inert while a prompt card owns the input', () => {
  const { interrupt } = setup({ mayStop: true, inert: true, onStop: vi.fn() })

  expect(interrupt).toBeUndefined()
})
