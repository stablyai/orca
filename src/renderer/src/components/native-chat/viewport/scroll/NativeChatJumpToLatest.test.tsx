// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { NativeChatJumpToLatest } from './NativeChatJumpToLatest'

afterEach(cleanup)

it('shows only the arrow: no count of what arrived', () => {
  const { getByRole } = render(
    <TooltipProvider>
      <NativeChatJumpToLatest visible onJump={() => {}} />
    </TooltipProvider>
  )
  const button = getByRole('button', { name: 'Jump to latest' })
  expect(button.textContent).toBe('')
  expect(button.querySelectorAll('svg')).toHaveLength(1)
})
