import { describe, expect, it, vi } from 'vitest'
import type { ProjectExecutionRuntimeResolution } from '../../../../../../shared/execution-host/project-execution-runtime'
import { findMissingWslDistroTerminalRefusal } from '../../../../../../shared/execution-host/project-runtime-terminal-refusal'
import { createWslDistroNotFoundDetector } from '../../../../../../shared/terminal/pty/lifecycle/wsl-distro-not-found-output'
import {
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

function exit(overrides: Partial<PaneWslDistroNotFoundExit> = {}) {
  const detector = createWslDistroNotFoundDetector()
  detector.observe(
    'There is no distribution with the supplied name.\r\nError code: Wsl/Service/WSL_E_DISTRO_NOT_FOUND\r\n'
  )
  const reportError = vi.fn()
  const forgetDistro = vi.fn(() => Promise.resolve())
  const handled = handlePaneWslDistroNotFoundExit({
    exitCode: 1,
    freshLocalSpawn: true,
    projectRuntime: WSL_RUNTIME,
    detector,
    reportError,
    forgetDistro,
    ...overrides
  })
  return { handled, reportError, forgetDistro }
}

describe('handlePaneWslDistroNotFoundExit', () => {
  it("replaces wsl.exe's refusal with the missing-distro refusal and forgets the distro", () => {
    const { handled, reportError, forgetDistro } = exit()
    expect(handled).toBe(true)
    expect(forgetDistro).toHaveBeenCalledWith('Ubuntu')
    expect(findMissingWslDistroTerminalRefusal(reportError.mock.calls[0][0])).toEqual({
      distro: 'Ubuntu',
      source: 'global-default'
    })
  })

  it('leaves other exits alone', () => {
    const started = createWslDistroNotFoundDetector()
    started.observe('user@host:~$ ')
    for (const overrides of [
      { exitCode: 0 },
      { freshLocalSpawn: false },
      { projectRuntime: undefined },
      { detector: started }
    ]) {
      const { handled, reportError, forgetDistro } = exit(overrides)
      expect(handled).toBe(false)
      expect(reportError).not.toHaveBeenCalled()
      expect(forgetDistro).not.toHaveBeenCalled()
    }
  })
})
