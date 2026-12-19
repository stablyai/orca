// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ProjectSecretBindingDialog } from './ProjectSecretBindingDialog'

afterEach(cleanup)

it('shows the bare reason when saving a binding fails across IPC', async () => {
  const onSave = vi
    .fn()
    .mockRejectedValue(
      new Error(
        "Error invoking remote method 'projects:setSecretBinding': Error: 1Password reference must start with op://"
      )
    )
  render(
    <ProjectSecretBindingDialog
      open
      mode="create"
      projectId="project-secrets"
      hostLabel="This device"
      hasExistingBinding={false}
      onOpenChange={vi.fn()}
      onSave={onSave}
      onRequestProviderSetup={vi.fn()}
    />
  )
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'API_KEY' } })
  fireEvent.click(screen.getByRole('button', { name: 'Add secret' }))
  expect(await screen.findByText('1Password reference must start with op://')).toBeTruthy()
  expect(screen.queryByText(/Error invoking remote method/)).toBeNull()
})

it('calls onSave only once on synchronous double submit', async () => {
  let resolveSave!: () => void
  const pendingSave = new Promise<void>((resolve) => {
    resolveSave = resolve
  })
  const onSave = vi.fn(() => pendingSave)
  render(
    <ProjectSecretBindingDialog
      open
      mode="create"
      projectId="project-secrets"
      hostLabel="This device"
      hasExistingBinding={false}
      onOpenChange={vi.fn()}
      onSave={onSave}
      onRequestProviderSetup={vi.fn()}
    />
  )
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'API_KEY' } })
  const form = screen.getByLabelText('Name').closest('form')!
  act(() => {
    fireEvent.submit(form)
    fireEvent.submit(form)
  })
  expect(onSave).toHaveBeenCalledTimes(1)
  await act(async () => {
    resolveSave()
    await pendingSave
  })
})
