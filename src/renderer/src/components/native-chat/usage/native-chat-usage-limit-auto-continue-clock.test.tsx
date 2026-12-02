// @vitest-environment happy-dom
import { cleanup, fireEvent, render } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { UsageLimitAutoContinueTool } from './NativeChatUsageLimitRowControls'
import type { NativeChatUsageLimitAutoContinueState } from './native-chat-usage-limit-auto-continue-setting'

afterEach(cleanup)

const chrome = ({ children }: { children: ReactNode }): ReactNode => (
  <TooltipProvider>{children}</TooltipProvider>
)

const settingsOpener = vi.hoisted(() => vi.fn())
vi.mock('./native-chat-usage-limit-auto-continue-setting', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return { ...actual, openUsageLimitContinueSetting: settingsOpener }
})

const clockButton = (auto: NativeChatUsageLimitAutoContinueState) => {
  const { container } = render(<UsageLimitAutoContinueTool auto={auto} autoTime="3:40 PM" />, {
    wrapper: chrome
  })
  return container.querySelector('button') as HTMLButtonElement
}

it('turns a cancelled cut back on instead of opening Settings', () => {
  const resume = vi.fn()
  const button = clockButton({ kind: 'cancelled', resume })
  expect(button.getAttribute('aria-label')).toBe("Won't continue automatically")
  fireEvent.click(button)
  expect(resume).toHaveBeenCalledTimes(1)
  expect(settingsOpener).not.toHaveBeenCalled()
})

it('says Orca stopped retrying a failed cut, not that Settings holds the answer', () => {
  const button = clockButton({ kind: 'failed' })
  expect(button.getAttribute('aria-label')).toMatch(/stopped retrying/)
})

it('cancels a scheduled cut', () => {
  const cancel = vi.fn()
  const button = clockButton({ kind: 'scheduled', resetsAt: Date.now(), cancel })
  fireEvent.click(button)
  expect(cancel).toHaveBeenCalledTimes(1)
})
