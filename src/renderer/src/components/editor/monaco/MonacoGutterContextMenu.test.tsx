// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest'
import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { MonacoGutterContextMenu } from './MonacoGutterContextMenu'

function EditorWithMenu(): React.JSX.Element {
  const [open, setOpen] = useState(false)
  return (
    <>
      <textarea aria-label="Editor" onContextMenu={() => setOpen(true)} />
      <MonacoGutterContextMenu
        open={open}
        onOpenChange={setOpen}
        onRestoreFocus={() => screen.getByLabelText('Editor').focus()}
        point={{ x: 20, y: 40 }}
        line={3}
        selection={null}
        fileId="file-1"
        filePath="/repo/src/a.ts"
        relativePath="src/a.ts"
      />
    </>
  )
}

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

afterEach(() => {
  cleanup()
})

it('gives focus back to the editor when Escape closes the gutter menu', async () => {
  render(<EditorWithMenu />)
  const editor = screen.getByLabelText('Editor')
  editor.focus()
  fireEvent.contextMenu(editor)
  await settle()
  fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
  await settle()
  expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  expect(editor).toHaveFocus()
})
