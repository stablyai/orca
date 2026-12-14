import { describe, expect, it, vi } from 'vitest'
import type { ProjectExecutionRuntimeResolution } from '../../../../../../shared/execution-host/project-execution-runtime'
import { findMissingWslDistroTerminalRefusal } from '../../../../../../shared/execution-host/project-runtime-terminal-refusal'
import { createWslDistroNotFoundDetector } from '../../../../../../shared/terminal/pty/lifecycle/wsl-distro-not-found-output'
import {
  createPaneWslDistroNotFoundDetector,
  handlePaneWslDistroNotFoundExit,
  type PaneWslDistroNotFoundExit
} from './pane-wsl-distro-not-found'

const WSL_RUNTIME: ProjectExecutionRuntimeResolution = {
  status: 'resolved',
  runtime: {
    kind: 'wsl',
    hostPlatform: 'wsl',
    projectId: 'p1',
    distro: 'Ubuntu',
    reason: 'global-default',
    cacheKey: 'p1:wsl:Ubuntu'
  }
}

async function exit(overrides: Partial<PaneWslDistroNotFoundExit> = {}, confirmed = true) {
  const detector = createWslDistroNotFoundDetector()
  detector.observe(
    'There is no distribution with the supplied name.\r\nError code: Wsl/Service/WSL_E_DISTRO_NOT_FOUND\r\n'
  )
  const reportError = vi.fn()
  const confirmUnregistered = vi.fn(() => Promise.resolve(confirmed))
  const handled = await handlePaneWslDistroNotFoundExit({
    exitCode: 1,
    freshLocalSpawn: true,
    inputAttempted: false,
    projectRuntime: WSL_RUNTIME,
    detector,
    reportError,
    confirmUnregistered,
    ...overrides
  })
  return { handled, reportError, confirmUnregistered }
}

describe('handlePaneWslDistroNotFoundExit', () => {
  it('reports the missing-distro refusal once main confirms the distro unregistered', async () => {
    const { handled, reportError, confirmUnregistered } = await exit()
    expect(handled).toBe(true)
    expect(confirmUnregistered).toHaveBeenCalledWith('Ubuntu')
    expect(findMissingWslDistroTerminalRefusal(reportError.mock.calls[0][0])).toEqual({
      distro: 'Ubuntu',
      source: 'global-default'
    })
  })

  it('reports nothing when the registry still lists the distro or cannot say', async () => {
    const { handled, reportError } = await exit({}, false)
    expect(handled).toBe(false)
    expect(reportError).not.toHaveBeenCalled()
  })

  it('never asks main about other exits, typed input included', async () => {
    const started = createWslDistroNotFoundDetector()
    started.observe('user@host:~$ ')
    for (const overrides of [
      { exitCode: 0 },
      { freshLocalSpawn: false },
      { inputAttempted: true },
      { projectRuntime: undefined },
      { detector: started },
      { detector: undefined }
    ]) {
      const { handled, reportError, confirmUnregistered } = await exit(overrides)
      expect(handled).toBe(false)
      expect(reportError).not.toHaveBeenCalled()
      expect(confirmUnregistered).not.toHaveBeenCalled()
    }
  })
})

describe('createPaneWslDistroNotFoundDetector', () => {
  it('keeps an output head only for a WSL-runtime pane', () => {
    expect(createPaneWslDistroNotFoundDetector(WSL_RUNTIME)).toBeDefined()
    expect(createPaneWslDistroNotFoundDetector(undefined)).toBeUndefined()
  })
})
