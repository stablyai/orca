import { describe, expect, it, vi } from 'vitest'

const { scanMock, publishMock } = vi.hoisted(() => ({
  scanMock: vi.fn(),
  publishMock: vi.fn()
}))

vi.mock('./workspace-port-actions', () => ({
  scanWorkspacePortsForTarget: scanMock,
  publishWorkspacePortScanForHost: publishMock,
  workspacePortScanKeyForTarget: vi.fn(() => 'host:all')
}))

import { refreshWorkspacePortScanForTarget } from './workspace-port-scan-refresh'

describe('refreshWorkspacePortScanForTarget IPC errors', () => {
  it('drops the IPC invoke wrapper from a failed scan reason', async () => {
    scanMock.mockRejectedValue(
      new Error(
        "Error invoking remote method 'workspacePorts:scan': Error: lsof exited with code 1"
      )
    )
    publishMock.mockReset()

    await refreshWorkspacePortScanForTarget({
      runtimeTarget: { kind: 'local' },
      replaceWorkspacePortScans: vi.fn(),
      getWorkspacePortScansByKey: () => ({})
    })

    expect(publishMock).toHaveBeenCalledTimes(1)
    expect(publishMock.mock.calls[0][0].scan.unavailableReason).toBe('lsof exited with code 1')
  })
})
