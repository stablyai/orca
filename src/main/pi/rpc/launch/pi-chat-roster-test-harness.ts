import type { AgentChildWorkEvidence } from '../../../../shared/agent-status/child-work/agent-status-child-work-evidence'
import {
  type ProviderRelayOpenWork,
  ProviderRelayWorkReader
} from '../../../daemon/provider-relay/provider-relay-work-markers'
import {
  type AgentStatusExtensionHarness,
  createAgentStatusExtensionHarness
} from '../../managed-extensions/agent-status/agent-status-extension-test-harness'
import { PI_RELAY_WORK_MARKERS } from '../relay/pi-relay-markers'
import { PI_RPC_SUBAGENTS_CHANNEL, PiRpcChildWorkRoster } from '../rpc-child-work-roster'

export function rosterHarness(...extensionSources: string[]) {
  return createAgentStatusExtensionHarness({
    kind: 'pi',
    extensionSources,
    env: { ORCA_STRUCTURED_SESSION: '1', ORCA_PANE_KEY: undefined }
  })
}

export async function captureRoster(pi: AgentStatusExtensionHarness, work?: ProviderRelayOpenWork) {
  const reader = new ProviderRelayWorkReader(PI_RELAY_WORK_MARKERS.markers)
  const evidence: AgentChildWorkEvidence[] = []
  const chat = new PiRpcChildWorkRoster((rows) => evidence.push(...rows), PI_RPC_SUBAGENTS_CHANNEL)
  const ctx = {
    frames: 0,
    sessionManager: { getSessionId: () => 'id', getSessionFile: () => 'a' },
    ui: {
      setStatus(statusKey: string, statusText?: string) {
        ctx.frames++
        const frame = { type: 'extension_ui_request', method: 'setStatus', statusKey, statusText }
        chat.receive(frame)
        if (work) {
          for (const change of reader.read(JSON.stringify(frame))) {
            work.apply(change)
          }
        }
      }
    }
  }
  await pi.callHook('session_start', {}, ctx)
  return { chat, evidence, ctx }
}
