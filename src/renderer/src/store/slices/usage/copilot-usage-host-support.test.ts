import { describe, expect, it, vi } from 'vitest'
import type { BackendConnectionPurpose } from '../../../../../shared/backend/backend-service-contract'
import type { CopilotUsageScanState } from '../../../../../shared/agent-usage/analytics/copilot-usage-types'
import { withCopilotHostSupport } from './copilot-usage-host-support'

const enabledState: CopilotUsageScanState = {
  enabled: true,
  isScanning: false,
  lastScanStartedAt: null,
  lastScanCompletedAt: null,
  lastScanError: null,
  hasAnyCopilotData: false
}

function apiRejecting(error: Error) {
  return {
    getScanState: vi.fn(
      async (_purpose?: BackendConnectionPurpose): Promise<CopilotUsageScanState> => {
        throw error
      }
    ),
    setEnabled: vi.fn(async (_args: { enabled: boolean }): Promise<CopilotUsageScanState> => {
      throw error
    }),
    refresh: vi.fn(async () => enabledState)
  }
}

const remote = { kind: 'environment', environmentId: 'env-1' } as const

describe('withCopilotHostSupport', () => {
  it('treats an older remote refusing copilotUsage as an absent provider', async () => {
    const api = withCopilotHostSupport(
      remote,
      apiRejecting(new Error('This usage operation is not supported.'))
    )
    await expect(api.getScanState()).resolves.toMatchObject({
      enabled: false,
      hostUnsupported: true,
      lastScanError: null
    })
    await expect(api.setEnabled({ enabled: true })).resolves.toMatchObject({
      hostUnsupported: true
    })
  })

  it('keeps other remote failures as failures', async () => {
    const api = withCopilotHostSupport(remote, apiRejecting(new Error('Connection lost')))
    await expect(api.getScanState()).rejects.toThrow('Connection lost')
  })

  it('maps unsupported refusals on a local-shaped target (web + unpaired env)', async () => {
    const api = withCopilotHostSupport(
      { kind: 'local' },
      apiRejecting(new Error('This usage operation is not supported.'))
    )
    await expect(api.getScanState()).resolves.toMatchObject({
      enabled: false,
      hostUnsupported: true,
      lastScanError: null
    })
  })
})
