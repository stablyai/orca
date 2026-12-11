// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BotConnectorPageRow } from './BotConnectorPageRow'

afterEach(cleanup)

describe('BotConnectorPageRow Check again focus', () => {
  it('moves focus to Back when the focused fix button unmounts on retry', () => {
    const onRetry = vi.fn()
    const baseProps = {
      rowKey: 'app:linear',
      page: 'app:linear',
      icon: null,
      name: 'Linear',
      description: 'Not confirmed',
      status: null,
      children: <p>Details</p>
    }
    const { rerender } = render(
      <BotConnectorPageRow
        {...baseProps}
        checking={false}
        fix={{ label: 'Check again', onClick: onRetry }}
      />
    )
    const checkAgain = screen.getByRole('button', { name: 'Check again' })
    checkAgain.focus()
    expect(document.activeElement).toBe(checkAgain)

    fireEvent.click(checkAgain)
    expect(onRetry).toHaveBeenCalledTimes(1)

    rerender(<BotConnectorPageRow {...baseProps} checking fix={null} />)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Connectors' }))
  })

  it('does not steal focus when the fix button unmounts while another control has focus', () => {
    const baseProps = {
      rowKey: 'app:linear',
      page: 'app:linear',
      icon: null,
      name: 'Linear',
      description: 'Not confirmed',
      status: null,
      children: <button type="button">Other</button>
    }
    const { rerender } = render(
      <BotConnectorPageRow
        {...baseProps}
        checking={false}
        fix={{ label: 'Check again', onClick: () => {} }}
      />
    )
    const other = screen.getByRole('button', { name: 'Other' })
    other.focus()
    expect(document.activeElement).toBe(other)

    rerender(<BotConnectorPageRow {...baseProps} checking fix={null} />)
    expect(document.activeElement).toBe(other)
  })
})
