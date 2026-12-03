import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { SshChannelMultiplexer } from '../../ssh/protocol/ssh-channel-multiplexer'
import { encodeJsonRpcFrame } from '../../ssh/protocol/remote-frame-protocol'
import type { AgentStatusHooksSettings } from '../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { AGENT_HOOK_NOTIFICATION_METHOD } from '../../../shared/agent-hook-listener/transport/agent-hook-relay'
import { wireWslRelayLink } from './wsl-hook-relay-link'

function createLinkHarness(getSettings: () => AgentStatusHooksSettings) {
  let onData: ((chunk: Buffer) => void) | undefined
  const mux = new SshChannelMultiplexer({
    write: () => true,
    onData: (cb) => {
      onData = cb
    },
    onClose: () => {}
  })
  const child = Object.assign(new EventEmitter(), {
    kill: vi.fn(() => true)
  })
  const ingest = vi.fn<(envelope: Record<string, unknown>, connectionId: string) => void>()

  wireWslRelayLink({
    mux,
    child,
    distro: 'Ubuntu',
    ingest,
    managedHookSettings: getSettings,
    requestHandlers: {},
    warn: () => {},
    onDead: () => {}
  })

  let seq = 1
  const sendHook = (params: Record<string, unknown>): void => {
    const frame = encodeJsonRpcFrame(
      { jsonrpc: '2.0', method: AGENT_HOOK_NOTIFICATION_METHOD, params },
      seq++,
      0
    )
    onData?.(frame)
  }

  return { mux, ingest, sendHook }
}

describe('wireWslRelayLink consent-gated ingest', () => {
  const disposables: SshChannelMultiplexer[] = []

  afterEach(() => {
    while (disposables.length > 0) {
      disposables.pop()?.dispose()
    }
  })

  it('drops declined or disabled agent events while ingesting allowed agents and statusUnavailable clears', () => {
    let settings: AgentStatusHooksSettings = {
      agentStatusHooksEnabled: true,
      agentHookConsent: { claude: 'declined', codex: 'granted' }
    }
    const { mux, ingest, sendHook } = createLinkHarness(() => settings)
    disposables.push(mux)

    // Declined agent is dropped whether identified by source or payload.agentType.
    sendHook({
      paneKey: 'tab-1:leaf-1',
      source: 'claude',
      payload: { state: 'working', prompt: 'hello', agentType: 'claude' }
    })
    sendHook({
      paneKey: 'tab-1:leaf-1',
      payload: { state: 'done', prompt: 'hello', agentType: 'claude' }
    })
    expect(ingest).not.toHaveBeenCalled()

    // Granted consent target and non-consent source are ingested with the distro connection id.
    const codexEnvelope = {
      paneKey: 'tab-1:leaf-2',
      source: 'codex',
      payload: { state: 'working', prompt: 'fix', agentType: 'codex' }
    }
    const openCodeEnvelope = {
      paneKey: 'tab-1:leaf-3',
      source: 'opencode',
      payload: { state: 'working', prompt: '', agentType: 'opencode' }
    }
    sendHook(codexEnvelope)
    sendHook(openCodeEnvelope)
    expect(ingest).toHaveBeenCalledTimes(2)
    expect(ingest).toHaveBeenNthCalledWith(1, codexEnvelope, 'wsl:Ubuntu')
    expect(ingest).toHaveBeenNthCalledWith(2, openCodeEnvelope, 'wsl:Ubuntu')

    // Live consent grant allows subsequent Claude events on the same link.
    settings = {
      agentStatusHooksEnabled: true,
      agentHookConsent: { claude: 'granted', codex: 'granted' }
    }
    const claudeAllowed = {
      paneKey: 'tab-1:leaf-1',
      source: 'claude',
      payload: { state: 'working', prompt: 'after grant', agentType: 'claude' }
    }
    sendHook(claudeAllowed)
    expect(ingest).toHaveBeenCalledTimes(3)
    expect(ingest).toHaveBeenNthCalledWith(3, claudeAllowed, 'wsl:Ubuntu')

    // Disabled agent drops normal events, but statusUnavailable clear envelopes still pass through.
    settings = {
      agentStatusHooksEnabled: true,
      disabledTuiAgents: ['opencode']
    }
    sendHook(openCodeEnvelope)
    expect(ingest).toHaveBeenCalledTimes(3)

    const clearEnvelope = {
      paneKey: 'tab-1:leaf-3',
      source: 'opencode',
      statusUnavailable: true,
      payload: null
    }
    sendHook(clearEnvelope)
    expect(ingest).toHaveBeenCalledTimes(4)
    expect(ingest).toHaveBeenNthCalledWith(4, clearEnvelope, 'wsl:Ubuntu')

    // Global hooks switch off drops status envelopes while still allowing explicit clears.
    settings = { agentStatusHooksEnabled: false }
    sendHook(claudeAllowed)
    expect(ingest).toHaveBeenCalledTimes(4)
    sendHook(clearEnvelope)
    expect(ingest).toHaveBeenCalledTimes(5)
  })
})
