// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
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
