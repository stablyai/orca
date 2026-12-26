// @vitest-environment happy-dom
import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentSessionTitleInlineRename } from './agent-session-title-inline-rename'

// The sidebar can remove a row while its name is being edited.
function SidebarRow({ onRename }: { onRename: (title: string | null) => void }): React.JSX.Element {
  const [visible, setVisible] = useState(true)
  return (
    <>
      <button type="button" onClick={() => setVisible(false)}>
        Collapse
      </button>
      {visible ? (
        <AgentSessionTitleInlineRename title="Old name" canRename onRename={onRename}>
          Old name
        </AgentSessionTitleInlineRename>
      ) : null}
    </>
  )
}

async function openRename(onRename: (title: string | null) => void): Promise<HTMLInputElement> {
  render(<SidebarRow onRename={onRename} />)
  fireEvent.doubleClick(screen.getByText('Old name'))
  const input = await screen.findByRole<HTMLInputElement>('textbox', { name: 'Rename session' })
  fireEvent.change(input, { target: { value: 'New name' } })
  return input
}

describe('AgentSessionTitleInlineRename', () => {
  afterEach(cleanup)

  it('saves once when the row unmounts mid-edit', async () => {
    const onRename = vi.fn()
    await openRename(onRename)
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Collapse' }))
    })
    expect(onRename).toHaveBeenCalledTimes(1)
    expect(onRename).toHaveBeenCalledWith('New name')
  })

  it('does not save a rename that Escape cancelled', async () => {
    const onRename = vi.fn()
    const input = await openRename(onRename)
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Escape' })
      fireEvent.click(screen.getByRole('button', { name: 'Collapse' }))
    })
    expect(onRename).not.toHaveBeenCalled()
  })
})
