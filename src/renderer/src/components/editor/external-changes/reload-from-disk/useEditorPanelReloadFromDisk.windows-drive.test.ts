// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import type { OpenFile } from '@/store/slices/editor/types/open-file'

vi.mock('./editor-reload-from-disk', () => ({
  reloadEditorFileFromDisk: vi.fn(async () => ({ kind: 'reloaded' }))
}))

import { reloadEditorFileFromDisk } from './editor-reload-from-disk'
import { useEditorPanelReloadFromDisk } from './useEditorPanelReloadFromDisk'

const file: OpenFile = {
  id: 'tab-1',
  filePath: '/mnt/c/src/app/index.ts',
  relativePath: 'index.ts',
  worktreeId: 'repo::/mnt/c/src/app',
  language: 'typescript',
  isDirty: false,
  mode: 'edit',
  runtimeEnvironmentId: 'wsl-env'
}

function setHost(stopped: boolean): void {
  useAppStore.setState({
    openFiles: [file],
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook reads only id and orcadDeployment.kind.
    runtimeEnvironments: [
      { id: 'wsl-env', orcadDeployment: { kind: 'wsl', distro: 'Ubuntu' } }
    ] as unknown as AppState['runtimeEnvironments'],
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook reads only state and distro.
    wslHostStatuses: (stopped
      ? { 'wsl-env': { state: 'distro-stopped', distro: 'Ubuntu' } }
      : {}) as unknown as AppState['wslHostStatuses']
  })
}

async function focusWindow(): Promise<void> {
  await act(async () => {
    window.dispatchEvent(new Event('focus'))
    await vi.advanceTimersByTimeAsync(600)
  })
}

describe('an open tab on a WSL host Windows drive', () => {
  const initial = useAppStore.getState()
  beforeEach(() => {
    vi.useFakeTimers()
    vi.mocked(reloadEditorFileFromDisk).mockClear()
  })
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    useAppStore.setState({
      openFiles: initial.openFiles,
      runtimeEnvironments: initial.runtimeEnvironments,
      wslHostStatuses: initial.wslHostStatuses
    })
  })

  const mount = () =>
    renderHook(() =>
      useEditorPanelReloadFromDisk({
        activeFile: file,
        fileContents: {},
        reloadContent: () => undefined,
        isVisible: true
      })
    )

  it('reloads from disk when the window regains focus, since the host never watches it', async () => {
    setHost(false)
    mount()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600)
    })
    vi.mocked(reloadEditorFileFromDisk).mockClear()
    await focusWindow()
    expect(reloadEditorFileFromDisk).toHaveBeenCalledWith(
      'tab-1',
      undefined,
      expect.objectContaining({ background: true })
    )
  })

  it('waits while the distro is stopped', async () => {
    setHost(true)
    mount()
    await focusWindow()
    expect(reloadEditorFileFromDisk).not.toHaveBeenCalled()
  })
})
