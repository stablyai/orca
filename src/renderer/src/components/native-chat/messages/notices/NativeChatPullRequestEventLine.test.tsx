// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { NativeChatPullRequestEventLine } from './NativeChatPullRequestEventLine'

const MESSAGE_ID = 'orca:pr-event%3Agithub.com%2Fstablyai%2Forca%233%3A8d5f74b3c0e1d2f3%3A1'

afterEach(() => {
  cleanup()
})

describe('NativeChatPullRequestEventLine', () => {
  it('renders a green passed badge for passing CI results', () => {
    const { container } = render(
      <TooltipProvider>
        <NativeChatPullRequestEventLine
          block={{ type: 'text', text: 'CI green on orca#3 at 8d5f74b', tone: 'success' }}
          messageId={MESSAGE_ID}
        />
      </TooltipProvider>
    )

    const badge = container.querySelector('[data-event-badge="passed"]')
    expect(badge).not.toBeNull()
    expect(badge?.querySelector('.bg-status-success')).not.toBeNull()
    expect(badge?.querySelector('svg')).not.toBeNull()
  })

  it('renders a red failed badge for failing CI results', () => {
    const { container } = render(
      <TooltipProvider>
        <NativeChatPullRequestEventLine
          block={{ type: 'text', text: 'CI failing on orca#3 at 8d5f74b', tone: 'failure' }}
          messageId={MESSAGE_ID}
        />
      </TooltipProvider>
    )

    const badge = container.querySelector('[data-event-badge="failed"]')
    expect(badge).not.toBeNull()
    expect(badge?.querySelector('.bg-destructive')).not.toBeNull()
    expect(badge?.querySelector('svg')).not.toBeNull()
  })

  it('keeps the passed badge on legacy CI rows without an explicit tone or parsed message id', () => {
    const { container } = render(
      <TooltipProvider>
        <NativeChatPullRequestEventLine block={{ type: 'text', text: 'CI passed' }} />
      </TooltipProvider>
    )

    const badge = container.querySelector('[data-event-badge="passed"]')
    expect(badge).not.toBeNull()
    expect(badge?.querySelector('.bg-status-success')).not.toBeNull()
  })
})
