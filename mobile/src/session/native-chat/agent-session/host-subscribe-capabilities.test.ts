import { describe, expect, it } from 'vitest'
import {
  AGENT_SESSION_PROMPT_SUGGESTIONS_RUNTIME_CAPABILITY,
  AGENT_SESSION_TEXT_APPEND_RUNTIME_CAPABILITY
} from '../../../../../src/shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { createStructuredAgentSessionSubscribeAsks } from '../../../../../src/shared/agent-session/view/live-read/structured-agent-session-subscribe-asks'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { recordRuntimeStatusProbe } from '../../../transport/connection/runtime-status-probe'
import { hostSubscribeCapabilities } from './mobile-structured-subscribe-capabilities'

function stubClientWithCapabilities(capabilities: string[]): RpcClient {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: runtime-status-probe only keys on the client object reference and generation.
  const client = { getGeneration: () => 1 } as unknown as RpcClient
  recordRuntimeStatusProbe(client, {
    capabilities,
    protocolVersion: 1,
    orcaVersion: '1.0.0'
  })
  return client
}

describe('hostSubscribeCapabilities', () => {
  it('declares promptSuggestions only when advertised by the host so older hosts never reject subscribe', async () => {
    const legacy = stubClientWithCapabilities([AGENT_SESSION_TEXT_APPEND_RUNTIME_CAPABILITY])
    const legacyCaps = await hostSubscribeCapabilities(legacy)
    expect(legacyCaps).toEqual({
      textAppend: { textAppend: 1 },
      promptSuggestions: false
    })
    const legacyAsk = await createStructuredAgentSessionSubscribeAsks({
      textAppend: Promise.resolve(legacyCaps.textAppend),
      promptSuggestions: Promise.resolve(legacyCaps.promptSuggestions)
    }).read()
    expect(legacyAsk.capabilities).toEqual({ textAppend: 1 })

    const modern = stubClientWithCapabilities([
      AGENT_SESSION_TEXT_APPEND_RUNTIME_CAPABILITY,
      AGENT_SESSION_PROMPT_SUGGESTIONS_RUNTIME_CAPABILITY
    ])
    const modernCaps = await hostSubscribeCapabilities(modern)
    expect(modernCaps).toEqual({
      textAppend: { textAppend: 1 },
      promptSuggestions: true
    })
    const modernAsk = await createStructuredAgentSessionSubscribeAsks({
      textAppend: Promise.resolve(modernCaps.textAppend),
      promptSuggestions: Promise.resolve(modernCaps.promptSuggestions)
    }).read()
    expect(modernAsk.capabilities).toEqual({ textAppend: 1, promptSuggestions: 1 })
  })
})
