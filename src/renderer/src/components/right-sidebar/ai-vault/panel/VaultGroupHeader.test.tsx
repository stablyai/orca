// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { aiVaultSessionAt } from '../../../../../../shared/ai-vault/session-display/ai-vault-session-test-fixture'
import { VaultGroupHeader } from './AiVaultPanelControls'

afterEach(() => {
  cleanup()
})

describe('VaultGroupHeader', () => {
  it('renders host header sessionCount with right-side chevron order and handles toggle', () => {
    const onToggle = vi.fn()
    render(
      <VaultGroupHeader
        group={{
          key: 'host:runtime:devbox',
          label: 'devbox',
          sessions: [],
          sessionCount: 5,
          isHostHeader: true
        }}
        collapsed={false}
        onToggle={onToggle}
      />
    )

    const button = screen.getByRole('button', { expanded: true })
    const children = Array.from(button.children)

    expect(screen.queryByText('0')).toBeNull()
    expect(children).toHaveLength(3)
    expect(children[0]?.textContent).toBe('devbox')
    expect(children[1]?.textContent).toBe('5')
    expect(children[2]?.tagName.toLowerCase()).toBe('svg')

    fireEvent.click(button)
    expect(onToggle).toHaveBeenCalledTimes(1)
  })

  it('falls back to group.sessions.length for directory headers and sets collapsed aria state', () => {
    render(
      <VaultGroupHeader
        group={{
          key: 'local::folder:/home/dev/workspaces/api',
          label: '/home/dev/workspaces/api',
          sessions: [
            aiVaultSessionAt('/home/dev/workspaces/api'),
            aiVaultSessionAt('/home/dev/workspaces/api')
          ]
        }}
        collapsed
        onToggle={vi.fn()}
      />
    )

    const button = screen.getByRole('button', { expanded: false })
    expect(button.textContent).toContain('/home/dev/workspaces/api')
    expect(screen.getByText('2')).not.toBeNull()
  })
})
