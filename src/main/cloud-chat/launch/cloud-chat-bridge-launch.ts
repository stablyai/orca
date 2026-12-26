import { join } from 'node:path'
import type { AgentSessionExecutionLocation } from '../../../shared/agent-session/lifecycle/agent-session-record'
import type { CloudChatAgent } from '../../../shared/agent-launch/cloud/cloud-chat-agent'
import { isNativeLocalLocation } from '../../../shared/execution-host/execution-host'
import { isBunStandaloneRuntime } from '../../../shared/runtime/bun-compiled-executable'
import type { AcpStructuredLaunch } from '../../acp/launch/acp-structured-launch-resolution'
import { ensureNodePtySpawnHelperExecutable } from '../../providers/local-pty/local-pty-executable-spawn'
import type { StructuredAgentLaunchPartResolver } from '../../runtime/agent-session/launch/structured-agent-launch-composition'
import { getForkedChildEntryPath } from '../../worker-threads/forked-child-entry-path'
import { cloudChatBridgeArgs } from '../bridge/cloud-chat-bridge-args'

const BRIDGE_ENTRY_FILE = 'cloud-chat-bridge-entry.js'

/** The bridge runs under Orca's own Node. On Windows an ended Codex leaves its cloud turn running,
 *  so Stop could not stop it. */
export function hostRunsCloudChats(platform: NodeJS.Platform = process.platform): boolean {
  return platform !== 'win32' && !isBunStandaloneRuntime()
}

export function supportsCloudChatLocation(location: AgentSessionExecutionLocation): boolean {
  return hostRunsCloudChats() && isNativeLocalLocation(location)
}

/** Starts Orca's bridge in place of the vendor's CLI, which has no chat server for its cloud. */
export function withCloudChatBridge(
  part: StructuredAgentLaunchPartResolver<AcpStructuredLaunch>,
  agent: CloudChatAgent,
  stateDirectory: string
): StructuredAgentLaunchPartResolver<AcpStructuredLaunch> {
  return async (basis, identity) => {
    const resolved = await part(basis, identity)
    const { command, prefixArgs } = resolved.launch
    if (agent === 'claude-cloud') {
      // The bridge starts Claude's cloud sessions in a terminal of its own.
      ensureNodePtySpawnHelperExecutable()
    }
    return {
      ...resolved,
      launch: {
        ...resolved.launch,
        // Set through `env`: the process supervisor drops this variable from a chat's environment.
        command: '/usr/bin/env',
        prefixArgs: [],
        args: [
          'ELECTRON_RUN_AS_NODE=1',
          process.execPath,
          getForkedChildEntryPath(BRIDGE_ENTRY_FILE),
          ...cloudChatBridgeArgs.write({
            agent,
            stateDirectory: join(stateDirectory, 'cloud-chats'),
            command,
            prefixArgs
          })
        ]
      }
    }
  }
}
