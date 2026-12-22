// Adds the bridge to one Codex launch. Whatever goes wrong here, the chat starts without it.
import { readCodexOwnedToolNames } from '../../bots/bot-tools-codex'
import type { StructuredAgentLaunchBasis } from '../../runtime/agent-session/launch/structured-agent-launch-composition'
import type { SessionMcpTools } from '../session-mcp-tools'
import {
  ORCHESTRATION_BRIDGE_SERVER_NAME,
  ORCHESTRATION_BRIDGE_TOOL_TIMEOUT_SEC
} from './orchestration-bridge-name'
import type { CodexOrchestrationBridge } from './orchestration-bridge-slot'

export type CodexBridgeLaunch = {
  /** Its token ends with this app, so an offered launch can't take a tool front that outlives it. */
  offered: boolean
  addTo(
    tools: SessionMcpTools,
    names: { codexHome: string; own: () => Promise<readonly string[]> }
  ): Promise<SessionMcpTools>
}

export function codexBridgeLaunch(
  bridge: CodexOrchestrationBridge | null,
  basis: Pick<StructuredAgentLaunchBasis, 'record' | 'start' | 'readOnly' | 'toolFree'>,
  launch: { kept: boolean; launchDirectory: string }
): CodexBridgeLaunch {
  const { record, start } = basis
  const offered =
    bridge !== null &&
    !launch.kept &&
    !start?.passive &&
    basis.readOnly === null &&
    !basis.toolFree &&
    orWithoutBridge(() => bridge.offers(record, launch.launchDirectory), false)
  return {
    offered,
    addTo: async (tools, { codexHome, own }) => {
      if (!bridge) {
        return tools
      }
      try {
        const taken =
          offered && tools.front === null
            ? new Set([
                ...(await own()),
                ...(await readCodexOwnedToolNames(codexHome)),
                ...tools.servers.map(({ name }) => name)
              ])
            : null
        if (start?.current() === false) {
          return tools
        }
        if (!taken || taken.has(ORCHESTRATION_BRIDGE_SERVER_NAME)) {
          bridge.revokeSession(record.sessionId, record.lease.runtimeFence)
          return tools
        }
        return tools.withAppBoundServer(await bridge.serverFor(record, launch.launchDirectory))
      } catch {
        console.warn('[orchestration-bridge] a chat started without the bridge')
        return tools
      }
    }
  }
}

/** Codex's default tool timeout is shorter than an approval may take. */
export function codexBridgeThreadConfig(tools: SessionMcpTools): Record<string, unknown> {
  return tools.servers.some(({ name }) => name === ORCHESTRATION_BRIDGE_SERVER_NAME)
    ? {
        [`mcp_servers.${ORCHESTRATION_BRIDGE_SERVER_NAME}.tool_timeout_sec`]:
          ORCHESTRATION_BRIDGE_TOOL_TIMEOUT_SEC
      }
    : {}
}

function orWithoutBridge<T>(read: () => T, otherwise: T): T {
  try {
    return read()
  } catch {
    return otherwise
  }
}
