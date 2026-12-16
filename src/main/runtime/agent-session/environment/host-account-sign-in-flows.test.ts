import { describe, expect, it } from 'vitest'
import { HostAccountSignInFlows } from './host-account-sign-in-flows'

describe('HostAccountSignInFlows', () => {
  it('keeps an emoji whole when a long login failure is capped', async () => {
    const flows = new HostAccountSignInFlows(async () => {
      throw new Error(`${'a'.repeat(599)}😀tail`)
    }, 'linux')
    const started = flows.start('owner', 'claude')
    const status = await flows.wait('owner', started.flowId, started.revision)
    expect(status.phase).toBe('failed')
    expect(status.error).toBe(`${'a'.repeat(599)}…`)
  })
})
