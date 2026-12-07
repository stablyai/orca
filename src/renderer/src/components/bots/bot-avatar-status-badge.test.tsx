// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { BotAvatarStatusBadge } from './bot-avatar-status-badge'

afterEach(() => {
  cleanup()
})

describe('BotAvatarStatusBadge', () => {
  it('labels paused bots as Paused instead of Inactive', () => {
    const { container, rerender } = render(
      <BotAvatarStatusBadge status="inactive" sleeping={false} />
    )
    expect(container.querySelector('.sr-only')?.textContent).toBe('Paused')

    rerender(<BotAvatarStatusBadge status="inactive" sleeping={true} />)
    expect(container.querySelector('.sr-only')?.textContent).toBe('Paused')
  })

  it('keeps disconnected (null), quiet active, and other status badges unchanged', () => {
    const disconnected = render(<BotAvatarStatusBadge status={null} sleeping={false} />)
    expect(disconnected.container.firstChild).toBeNull()
    disconnected.unmount()

    const active = render(<BotAvatarStatusBadge status="active" sleeping={false} />)
    expect(active.container.firstChild).toBeNull()
    active.unmount()

    const permission = render(<BotAvatarStatusBadge status="permission" sleeping={false} />)
    expect(permission.container.querySelector('.sr-only')?.textContent).toBe('Needs permission')
    permission.unmount()

    const stopped = render(
      <TooltipProvider>
        <BotAvatarStatusBadge
          status="active"
          sleeping={false}
          stopTip={{ title: 'Usage limit reached', detail: 'Resumes soon' }}
        />
      </TooltipProvider>
    )
    expect(stopped.getByRole('img', { name: 'Usage limit reached. Resumes soon' })).toBeTruthy()
  })
})
