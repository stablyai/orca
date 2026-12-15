import { describe, expect, it, vi } from 'vitest'
import type { ProjectExecutionRuntimeResolution } from '../../../../../../shared/execution-host/project-execution-runtime'
import { paneSessionStub as stub } from '../test-fixtures/pane-session-stub'
import { installTerminalLaunchInputAttempt } from '../startup/terminal-launch-input-attempt'
import { bindCaptureTransportOutputCallbacks } from './transport-output-callbacks'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'

vi.mock('../startup/terminal-launch-result-policy', () => ({
  applyTerminalLaunchResult: vi.fn(),
  captureTerminalLaunchContext: vi.fn()
}))
vi.mock('../../diagnostics/startup/terminal-startup-timing', async () => {
  const { paneSessionStub } = await import('../test-fixtures/pane-session-stub')
  return { createTerminalStartupTiming: () => paneSessionStub() }
})

const WSL_RUNTIME: ProjectExecutionRuntimeResolution = {
  status: 'resolved',
  runtime: {
    kind: 'wsl',
    hostPlatform: 'wsl',
    projectId: 'p1',
    distro: 'Ubuntu',
    reason: 'project-override',
    cacheKey: 'p1:wsl:Ubuntu'
  }
}

function captureOutput(projectRuntime: ProjectExecutionRuntimeResolution | undefined) {
  const transport = stub()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: members the output path reads are set; the rest are no-op stubs.
  const session = stub({
    transport,
    pane: stub({ id: 1 }),
    predictiveEcho: undefined,
    deps: stub({ paneTransportsRef: { current: new Map([[1, transport]]) } }),
    disposed: false,
    transportStreamGeneration: 0,
    pendingHiddenSnapshotFit: null,
    pendingReattachFit: null,
    startupTiming: null,
    projectRuntime
  }) as ConnectPanePtySession
  installTerminalLaunchInputAttempt(session)
  bindCaptureTransportOutputCallbacks(session)
  const { callbacks } = session.captureTransportOutputCallbacks(vi.fn(), null)
  callbacks.onData('There is no distribution with the supplied name.\r\n')
  return session.currentProcessExitState.wslDistroNotFound
}

describe('a WSL pane output stream', () => {
  it("feeds its output to the pane's distro-not-found detector", () => {
    expect(captureOutput(WSL_RUNTIME)?.detected()).toBe(true)
  })

  it('keeps no output head for a pane that is not on a WSL runtime', () => {
    expect(captureOutput(undefined)).toBeUndefined()
  })
})
