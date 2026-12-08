// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { FileExplorerTreeStatus } from './FileExplorerTreeStatus'

afterEach(cleanup)

describe('FileExplorerTreeStatus while a switch starts a WSL distro', () => {
  it('names the distro being started next to the spinner', () => {
    const view = render(
      <FileExplorerTreeStatus isLoading error={null} isEmpty startingWslDistro="orca-qa-g2" />
    )
    expect(view.getByRole('status').textContent).toBe('Starting orca-qa-g2…')
  })

  it('shows only the spinner for an ordinary load', () => {
    const view = render(<FileExplorerTreeStatus isLoading error={null} isEmpty />)
    expect(view.queryByRole('status')).toBeNull()
  })
})
