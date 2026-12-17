import { afterEach, expect, it, vi } from 'vitest'
import { toRemoteRuntimePtyId } from '../../../../../shared/remote-runtime/remote-runtime-pty-id'
import {
  decodeTerminalStreamFrame,
  TerminalStreamOpcode
} from '../../../../../shared/terminal/stream/terminal-stream-protocol'
import { replaceRuntimeEnvironmentRevisions } from '../../rpc/environment-revisions/runtime-environment-revision'
import {
  stubRuntimeEnvironmentBridge,
  type RecordedRuntimeSubscriptionCallbacks
} from '../../rpc/testing/runtime-environment-bridge-fixture'
import { subscribeToRuntimeTerminalData } from './runtime-terminal-data-subscription'

afterEach(() => {
  replaceRuntimeEnvironmentRevisions([])
  vi.unstubAllGlobals()
})

it.each(['before opening', 'during setup'])(
  'refuses a WSL observer when its parent is replaced %s',
  async (when) => {
    const host = { id: 'server', createdAt: 1, pairingRevision: 7 }
    replaceRuntimeEnvironmentRevisions([host])
    const wsl = 'relayed-wsl:server:wsl%3AUbuntu'
    const ptyId = toRemoteRuntimePtyId('term_123', wsl)
    let subscribed = false
    stubRuntimeEnvironmentBridge({
      subscribe: async (
        {
          selector,
          expectedEnvironmentPairingRevision
        }: { selector: string; expectedEnvironmentPairingRevision?: number },
        callbacks: RecordedRuntimeSubscriptionCallbacks
      ) => {
        if (selector !== wsl) {
          throw new Error('Wrong execution host')
        }
        if (when === 'before opening' && expectedEnvironmentPairingRevision === 7) {
          throw new Error('Runtime environment pairing changed')
        }
        callbacks.onResponse({ ok: true, result: { type: 'ready' } })
        if (when === 'during setup') {
          replaceRuntimeEnvironmentRevisions([host], { retired: [host.id], sameHost: [] })
        }
        return {
          unsubscribe() {},
          sendBinary(bytes: Uint8Array) {
            subscribed ||=
              decodeTerminalStreamFrame(bytes)?.opcode === TerminalStreamOpcode.Subscribe
          }
        }
      }
    })
    await expect(subscribeToRuntimeTerminalData(ptyId, 'observer', () => {})).rejects.toThrow(
      /pairing changed|removed or replaced/
    )
    expect(subscribed).toBe(false)
  }
)
