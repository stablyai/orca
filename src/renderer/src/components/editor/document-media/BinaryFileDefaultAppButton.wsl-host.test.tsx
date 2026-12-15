// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { registerWindowsPathAccessEnvironments } from '@/lib/files/os-open/windows-path-access'
import type * as RangeClient from '@/runtime/files/reads/runtime-file-range-client'

const { statRemoteRuntimeFile, toastError } = vi.hoisted(() => ({
  statRemoteRuntimeFile: vi.fn(),
  toastError: vi.fn()
}))

vi.mock('@/runtime/files/reads/runtime-file-range-client', async (importOriginal) => ({
  ...(await importOriginal<typeof RangeClient>()),
  statRemoteRuntimeFile
}))
vi.mock('sonner', () => ({ toast: { error: toastError, info: vi.fn(), success: vi.fn() } }))

import { BinaryFileDefaultAppButton } from './BinaryFileDefaultAppButton'
import { useAppStore } from '@/store'

const openFilePath = vi.fn(async () => true)
const originalApi = window.api
const originalAgent = navigator.userAgent
const WSL_HOST = {
  id: 'wsl-ubuntu',
  topodDeployment: { kind: 'wsl' as const, distro: 'Ubuntu', localPort: 7000, remotePort: 7001 }
}
const source = {
  target: { kind: 'environment' as const, environmentId: 'wsl-ubuntu' },
  filePath: '/home/me/repo/report.pdf',
  relativePath: 'report.pdf',
  worktreeId: 'wt-1'
}

function setUserAgent(value: string): void {
  Object.defineProperty(navigator, 'userAgent', { value, configurable: true })
}

beforeEach(() => {
  openFilePath.mockClear()
  statRemoteRuntimeFile.mockReset()
  toastError.mockReset()
  setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Orca')
  registerWindowsPathAccessEnvironments(() => [WSL_HOST])
  Object.defineProperty(window, 'api', {
    value: { ...originalApi, shell: { ...originalApi?.shell, openFilePath } },
    configurable: true,
    writable: true
  })
})

afterEach(() => {
  cleanup()
  useAppStore.setState({ wslHostStatuses: {} })
  setUserAgent(originalAgent)
  registerWindowsPathAccessEnvironments(() => [])
  Object.defineProperty(window, 'api', { value: originalApi, configurable: true, writable: true })
})

it('offers and performs an in-place open for a WSL host file once the host answers (#63251)', async () => {
  statRemoteRuntimeFile.mockResolvedValue({ size: 1, isDirectory: false, mtime: 1 })
  render(<BinaryFileDefaultAppButton source={source} />)
  fireEvent.click(screen.getByRole('button', { name: 'Open with default app' }))
  await waitFor(() =>
    expect(openFilePath).toHaveBeenCalledWith('/home/me/repo/report.pdf', 'runtime:wsl-ubuntu')
  )
})

it('refuses before the share is touched when the stopped host cannot answer (E9)', async () => {
  statRemoteRuntimeFile.mockRejectedValue(new Error('Runtime environment is not connected'))
  render(<BinaryFileDefaultAppButton source={source} />)
  fireEvent.click(screen.getByRole('button', { name: 'Open with default app' }))
  await waitFor(() =>
<<<<<<< HEAD
    expect(toastError).toHaveBeenCalledWith("Topo couldn't check whether Ubuntu is running")
=======
    expect(toastError).toHaveBeenCalledWith("Failed to open 'report.pdf'.", {
      description: "Orca couldn't check whether Ubuntu is running",
      action: undefined
    })
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32
  )
  expect(openFilePath).not.toHaveBeenCalled()
})

it('says a stopped distro is stopped and offers Start, which is the only thing that boots it', async () => {
  useAppStore.setState({
    wslHostStatuses: {
      'wsl-ubuntu': {
        environmentId: 'wsl-ubuntu',
        distro: 'Ubuntu',
        state: 'distro-stopped',
        detail: null
      }
    }
  })
  render(<BinaryFileDefaultAppButton source={source} />)
  fireEvent.click(screen.getByRole('button', { name: 'Open with default app' }))
  await waitFor(() =>
    expect(toastError).toHaveBeenCalledWith("Failed to open 'report.pdf'.", {
      description: 'Ubuntu is stopped',
      action: expect.objectContaining({ label: 'Start' })
    })
  )
  expect(statRemoteRuntimeFile).not.toHaveBeenCalled()
  expect(openFilePath).not.toHaveBeenCalled()
})
