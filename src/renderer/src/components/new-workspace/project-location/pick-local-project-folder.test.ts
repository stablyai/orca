// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { pickLocalProjectLocationFolder } from './pick-local-project-folder'

const { pickFolder } = vi.hoisted(() => {
  const pickFolder = vi.fn()
  Object.assign(window, { api: { repos: { pickFolder } } })
  return { pickFolder }
})

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))

it('shows the folder picker reason without Electron’s IPC wrapper', async () => {
  pickFolder.mockRejectedValue(
    new Error("Error invoking remote method 'repos:pickFolder': Error: dialog unavailable")
  )

  await pickLocalProjectLocationFolder(() => {})

  expect(toast.error).toHaveBeenCalledWith('dialog unavailable')
})
