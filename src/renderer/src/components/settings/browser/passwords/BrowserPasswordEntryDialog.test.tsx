// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { BrowserPasswordEntryDialog } from './BrowserPasswordEntryDialog'

vi.mock('@/lib/bot-catalog', () => ({ useBots: () => [], useBotsEnabled: () => false }))

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

// The login itself was saved, only its agent access was not: closing must still refresh the list,
// or it keeps the old username and the next edit starts from it.
it('reports a saved login on close when only its agent access failed to change', async () => {
  const updateEntry = vi.fn(async () => ({ ok: true }))
  vi.stubGlobal('api', {
    browserPasswords: {
      updateEntry,
      setAgentAccess: async () => ({ ok: false, reason: 'auth-failed' }),
      listAgentAudit: async () => []
    }
  })
  const onDone = vi.fn()
  render(
    <BrowserPasswordEntryDialog
      browserProfileId="default"
      start={{
        mode: 'edit',
        entryId: 'e1',
        site: 'https://login.example.test',
        username: 'alice',
        password: 'made-up-password-0001',
        note: '',
        agentAccess: { mode: 'ask' }
      }}
      onDone={onDone}
    />
  )
  fireEvent.change(screen.getByDisplayValue('alice'), { target: { value: 'bob' } })
  fireEvent.click(screen.getByRole('radio', { name: 'Never' }))
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  await screen.findByText('Agent access was not changed: Orca could not confirm it is you.')
  expect(updateEntry).toHaveBeenCalledWith(expect.objectContaining({ username: 'bob' }))
  expect(onDone).not.toHaveBeenCalled()

  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(onDone).toHaveBeenCalledWith(true)
})

// A save that ends after the form closed would miss the list refresh, or close the next form
// opened in its place, so the form cannot be closed while one is in flight.
it('cannot be closed while a save is in flight, and reports the save once it ends', async () => {
  let finishUpdate = (): void => {}
  const updateEntry = vi.fn(
    () =>
      new Promise<{ ok: true }>((resolve) => {
        finishUpdate = () => resolve({ ok: true })
      })
  )
  vi.stubGlobal('api', {
    browserPasswords: {
      updateEntry,
      setAgentAccess: async () => ({ ok: true }),
      listAgentAudit: async () => []
    }
  })
  const onDone = vi.fn()
  render(
    <BrowserPasswordEntryDialog
      browserProfileId="default"
      start={{
        mode: 'edit',
        entryId: 'e1',
        site: 'https://login.example.test',
        username: 'alice',
        password: 'made-up-password-0001',
        note: '',
        agentAccess: { mode: 'ask' }
      }}
      onDone={onDone}
    />
  )
  fireEvent.change(screen.getByDisplayValue('alice'), { target: { value: 'bob' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(updateEntry).toHaveBeenCalledTimes(1))

  fireEvent.keyDown(screen.getByDisplayValue('bob'), { key: 'Escape' })
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(onDone).not.toHaveBeenCalled()

  finishUpdate()
  await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1))
  expect(onDone).toHaveBeenCalledWith(true)
})
