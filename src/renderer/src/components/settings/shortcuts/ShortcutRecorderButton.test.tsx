// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { keybindingFromInput } from '../../../../../shared/keybindings/input'
import { TooltipProvider } from '../../ui/tooltip'
import { ShortcutRecorderButton } from './ShortcutRecorderButton'

afterEach(cleanup)

function captureKoreanCtrlM(keyCode: number): unknown {
  const onCapture = vi.fn()
  render(
    <TooltipProvider delayDuration={0}>
      <ShortcutRecorderButton
        actionId="dashboard.toggle"
        title="Toggle agent dashboard"
        platform="darwin"
        isDigitIndex={false}
        binding={null}
        bindingIndex={0}
        bindingCount={0}
        recording
        onStartRecording={vi.fn()}
        onCancelRecording={vi.fn()}
        onCapture={onCapture}
        onClearError={vi.fn()}
      />
    </TooltipProvider>
  )
  fireEvent.keyDown(screen.getByRole('button'), {
    key: 'ㅡ',
    code: 'KeyM',
    ctrlKey: true,
    keyCode
  })
  return keybindingFromInput(onCapture.mock.calls[0][1], 'darwin')
}

it('records a macOS non-Latin Ctrl+letter by physical key unless the IME owns it', () => {
  expect(captureKoreanCtrlM(77)).toEqual({ ok: true, value: 'Ctrl+M' })
  cleanup()
  expect(captureKoreanCtrlM(229)).toMatchObject({ ok: false })
})
