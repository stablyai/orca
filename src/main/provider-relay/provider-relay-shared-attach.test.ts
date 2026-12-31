import { describe, expect, it, vi } from 'vitest'
import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import type { ProviderRelayChannel } from './provider-relay-channel'
import { attachSharedProviderRelay } from './provider-relay-shared-attach'

const KEPT_RELAY = {
  relayId: 'relay-1',
  chatKey: 'chat-1',
  agent: 'codex',
  pid: 42,
  spawnedAtMs: 1,
  attached: false,
  exit: null,
  nextSeq: 1,
  ackedSeq: 0,
  pendingCount: 0
}

describe('attachSharedProviderRelay', () => {
  it('explains how to recover when Windows denies access to the kept daemon', async () => {
    using _platform = vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    const accessDenied = Object.assign(new Error('Access is denied'), { code: 'EACCES' })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the refused attach only needs the daemon connection attempt.
    const client = {
      ensureConnectedWithin: vi.fn().mockRejectedValue(accessDenied)
    } as unknown as DaemonClient
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the refused attach never calls the channel's relay methods.
    const channel = { client } as ProviderRelayChannel
    const createChild = vi.fn()

    await expect(
      attachSharedProviderRelay(
        { channel, info: KEPT_RELAY },
        { chatKey: 'chat-1', markers: { agent: 'codex', markers: [] } },
        createChild
      )
    ).rejects.toMatchObject({
      code: 'access-denied',
      providerDiagnostic: {
        text: "Windows is blocking Orca from this chat's agent, which may still be running as an administrator. Quit Orca completely and reopen it with Run as administrator to reconnect without starting a second agent.",
        audience: 'person'
      }
    })
    expect(createChild).not.toHaveBeenCalled()
  })
})
