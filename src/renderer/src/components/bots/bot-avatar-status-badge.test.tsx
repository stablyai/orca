// @vitest-environment happy-dom

import { render } from '@testing-library/react'
import { expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { BotAvatarStatusBadge } from './bot-avatar-status-badge'

function stopLabel(title: string, detail: string): string | null {
  const { container } = render(
    <TooltipProvider>
      <BotAvatarStatusBadge status="inactive" sleeping={false} stopTip={{ title, detail }} />
    </TooltipProvider>
  )
  return container.querySelector('[role="img"]')?.getAttribute('aria-label') ?? null
}

it('adds no second stop after a German closing quote', () => {
  expect(stopLabel('„Limit erreicht!“', 'Weiter um 20:13')).toBe(
    '„Limit erreicht!“ Weiter um 20:13'
  )
})

it('adds no second stop after a full-width closing quote', () => {
  const label = stopLabel('＂上限に達しました。＂', '20:13に再開')
  expect(label?.startsWith('＂上限に達しました。＂')).toBe(true)
  expect(label).not.toContain('＂。')
})

it('still stops a title that ends without one', () => {
  expect(stopLabel('Usage limit reached', 'Resumes 8:13 PM')).toBe(
    'Usage limit reached. Resumes 8:13 PM'
  )
})
