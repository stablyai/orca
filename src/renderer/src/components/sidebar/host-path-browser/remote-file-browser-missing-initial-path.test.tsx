// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { RemoteFileBrowser } from './RemoteFileBrowser'

// A fresh remote host may not have the suggested create parent, so the picker's initial listing
// falls back to the home directory once instead of dead-ending on ENOENT; only the initial load
// falls back — a failed navigation keeps its error.

const originalApi = window.api

const HOME_LISTING = {
  resolvedPath: '/home/nick',
  entries: [{ name: 'projects', isDirectory: true }],
  pathFlavor: 'posix' as const
}

function stubBrowseDir(impl: (call: { targetId: string; dirPath: string }) => unknown): void {
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: { ...originalApi, ssh: { ...originalApi?.ssh, browseDir: vi.fn(impl) } }
  })
}

afterEach(() => {
  cleanup()
  Object.defineProperty(window, 'api', { configurable: true, value: originalApi })
  vi.restoreAllMocks()
})

function renderBrowser(initialPath: string): void {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  render(
    <RemoteFileBrowser
      targetId="ssh-1"
      initialPath={initialPath}
      onSelect={() => {}}
      onCancel={() => {}}
    />
  )
}

it('opens the home listing when the suggested initial directory does not exist', async () => {
  stubBrowseDir(async ({ dirPath }) => {
    if (dirPath === '/home/nick/orca/projects') {
      throw new Error("ENOENT: no such file or directory, stat '/home/nick/orca/projects'")
    }
    return HOME_LISTING
  })

  renderBrowser('/home/nick/orca/projects')

  expect(await screen.findByRole('option')).toBeTruthy()
  expect(screen.queryByText(/ENOENT/)).toBeNull()
  expect(window.api.ssh.browseDir).toHaveBeenCalledWith({ targetId: 'ssh-1', dirPath: '~' })
})

it('still reports the error when the home listing fails too', async () => {
  stubBrowseDir(async ({ dirPath }) => {
    throw new Error(`ENOENT: no such file or directory, stat '${dirPath}'`)
  })

  renderBrowser('/home/nick/orca/projects')

  expect(await screen.findByText(/ENOENT/)).toBeTruthy()
  expect(window.api.ssh.browseDir).toHaveBeenCalledTimes(2)
})

it('does not fall back when a navigation into a missing directory fails', async () => {
  stubBrowseDir(async ({ dirPath }) => {
    if (dirPath === '~') {
      return HOME_LISTING
    }
    throw new Error(`ENOENT: no such file or directory, stat '${dirPath}'`)
  })

  renderBrowser('~')

  const row = await screen.findByRole('option')
  fireEvent.click(row)

  expect(await screen.findByText(/ENOENT/)).toBeTruthy()
  expect(window.api.ssh.browseDir).toHaveBeenCalledTimes(2)
})
