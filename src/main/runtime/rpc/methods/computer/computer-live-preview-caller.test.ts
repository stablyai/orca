import { describe, expect, it, vi } from 'vitest'
import type { RpcContext } from '../../core'

const forwarded: Record<string, unknown>[] = []

vi.mock('../../../../computer/sidecar-transport/sidecar-client', () => ({
  callComputerSidecarAction: async (_method: string, params: Record<string, unknown>) => {
    forwarded.push(params)
    return {
      snapshot: {
        app: { name: 'TextEdit', bundleId: null, pid: 42 },
        window: { id: 7, title: 'Notes' }
      }
    }
  },
  callComputerSidecarCapabilities: async () => ({}),
  callComputerSidecarCaptureWindow: async () => ({}),
  callComputerSidecarLaunchApp: async () => ({}),
  callComputerSidecarListApps: async () => ({}),
  callComputerSidecarListWindows: async () => ({}),
  callComputerSidecarSnapshot: async () => ({})
}))

const { COMPUTER_METHODS } = await import('./computer')
const { computerLivePreviewTargets } =
  await import('../../../../computer/live-preview/computer-live-preview-targets')

async function click(callerSessionId: string, ctx: Partial<RpcContext>): Promise<void> {
  const method = COMPUTER_METHODS.find((entry) => entry.name === 'computer.click')!
  const params = method.params.parse({ app: 'TextEdit', x: 5, y: 5, callerSessionId })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the click handler reads only params, ctx.caller and ctx.pairedDeviceId.
  const handler = method.handler as (params: unknown, ctx: RpcContext) => Promise<unknown>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above; no runtime service is touched.
  await handler(params, ctx as RpcContext)
}

describe('computer-use live preview caller routing', () => {
  it('lets only this host’s CLI name the chat whose window it used', async () => {
    await click('chat-local', { caller: { kind: 'local-cli' } })
    await click('chat-paired', {
      caller: { kind: 'paired-device', deviceId: 'phone', agent: true },
      pairedDeviceId: 'phone'
    })
    await click('chat-window', { caller: { kind: 'desktop' } })

    expect(computerLivePreviewTargets.get('chat-local')).toMatchObject({
      app: { pid: 42 },
      windowId: 7
    })
    expect(computerLivePreviewTargets.get('chat-paired')).toBeNull()
    expect(computerLivePreviewTargets.get('chat-window')).toBeNull()
    expect(forwarded).toHaveLength(3)
    expect(forwarded.some((params) => 'callerSessionId' in params)).toBe(false)
  })
})
