// Adds the bridge to one Codex launch. Whatever goes wrong here, the chat starts without it.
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
  /** Empty unless `addTo` added the bridge: a person's own server may share its name. */
  threadConfig(): Record<string, unknown>
}

export async function codexBridgeLaunch(
  bridge: CodexOrchestrationBridge | null,
  basis: Pick<StructuredAgentLaunchBasis, 'record' | 'start' | 'readOnly' | 'toolFree'>,
  launch: { kept: boolean; launchDirectory: string }
): Promise<CodexBridgeLaunch> {
  const { record, start } = basis
  const offered =
    bridge !== null &&
    !launch.kept &&
    !start?.passive &&
    basis.readOnly === null &&
    !basis.toolFree &&
    (await bridge.offers(record, launch.launchDirectory).catch(() => false))
  let added = false
  return {
    offered,
    // Codex's default tool timeout is shorter than an approval may take.
    threadConfig: () =>
      added
        ? {
            [`mcp_servers.${ORCHESTRATION_BRIDGE_SERVER_NAME}.tool_timeout_sec`]:
              ORCHESTRATION_BRIDGE_TOOL_TIMEOUT_SEC
          }
        : {},
    addTo: async (tools, { codexHome, own }) => {
      if (!bridge) {
        return tools
      }
      try {
        const { readCodexOwnedToolNames } = await import('../../bots/bot-tools-codex')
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
        const server = await bridge.serverFor(record, launch.launchDirectory)
        if (start?.current() === false) {
          bridge.revokeSession(record.sessionId, record.lease.runtimeFence)
          return tools
        }
        const withBridge = tools.withAppBoundServer(server)
        added = true
        return withBridge
      } catch {
        console.warn('[orchestration-bridge] a chat started without the bridge')
        return tools
      }
    }
  }
}
