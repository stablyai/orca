// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { BotAvatarStatusBadge } from './bot-avatar-status-badge'

afterEach(cleanup)

function badgeName(title: string, detail: string): string | null {
  render(
    <TooltipProvider>
      <BotAvatarStatusBadge status={null} sleeping={false} stopTip={{ title, detail }} />
    </TooltipProvider>
  )
  return screen.getByRole('img').getAttribute('aria-label')
}

it('stops a CJK title with 。 and no space', () => {
  expect(badgeName('已达使用上限', '恢复时间：15:00')).toBe('已达使用上限。恢复时间：15:00')
})

it('adds no second stop after a title that already ends in one', () => {
  expect(badgeName('使用上限に達しました。', 'リセット: 15:00')).toBe(
    '使用上限に達しました。リセット: 15:00'
  )
})

it('stops an English title with ". ", even when it ends in a closing bracket', () => {
  expect(badgeName('Usage limit (5h)', 'Resumes 3:00 PM')).toBe('Usage limit (5h). Resumes 3:00 PM')
})
