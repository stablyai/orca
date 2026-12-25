// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { Toaster, toast } from 'sonner'
import { afterEach, expect, it } from 'vitest'
import { ResetUndoSessionContext, useResetUndoSession } from '@/lib/notifications/reset-undo'
import { AgentCommandOverrideInput } from './AgentCommandOverrideInput'

let saved: string | undefined

function CommandSettings() {
  const session = useResetUndoSession()
  const [command, setCommand] = useState(saved)
  return (
    <ResetUndoSessionContext value={session}>
      {/* The settings row re-keys the field on every saved command. */}
      <AgentCommandOverrideInput
        key={command}
        defaultCmd="claude"
        cmdOverride={command}
        undoField="claude:command"
        onSaveOverride={async (value) => {
          await Promise.resolve()
          saved = value || undefined
          setCommand(saved)
        }}
      />
    </ResetUndoSessionContext>
  )
}

function renderSettings(open = true) {
  return (
    <>
      <Toaster />
      {open ? <CommandSettings /> : null}
    </>
  )
}

afterEach(() => {
  toast.dismiss()
  cleanup()
})

it('restores a reset command after its field remounted', async () => {
  saved = '/opt/my claude'
  render(renderSettings())

  fireEvent.click(screen.getByRole('button', { name: 'Reset' }))
  const undo = await screen.findByRole('button', { name: 'Undo' })
  expect(saved).toBeUndefined()

  fireEvent.click(undo)
  await waitFor(() => expect(saved).toBe('/opt/my claude'))
})

it('withdraws Undo once the command is edited again or its settings close', async () => {
  saved = 'old'
  const { rerender } = render(renderSettings())

  fireEvent.click(screen.getByRole('button', { name: 'Reset' }))
  await screen.findByRole('button', { name: 'Undo' })
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'new' } })
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull())
  fireEvent.blur(screen.getByRole('textbox'))
  await waitFor(() => expect(saved).toBe('new'))

  fireEvent.click(await screen.findByRole('button', { name: 'Reset' }))
  await screen.findByRole('button', { name: 'Undo' })
  rerender(renderSettings(false))
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull())
  expect(saved).toBeUndefined()
})
