import type { AgentSessionExecutionLocation } from '../../../shared/agent-session/lifecycle/agent-session-record'
import type { CloudChatAgent } from '../../../shared/agent-launch/cloud/cloud-chat-agent'
import { isNativeLocalLocation } from '../../../shared/execution-host/execution-host'
import { isBunStandaloneRuntime } from '../../../shared/runtime/bun-compiled-executable'
import type { AcpStructuredLaunch } from '../../acp/launch/acp-structured-launch-resolution'
import { ensureNodePtySpawnHelperExecutableAsync } from '../../pty/rust-pty-host/node-pty-fallback'
import type { StructuredAgentLaunchPartResolver } from '../../runtime/agent-session/launch/structured-agent-launch-composition'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../../worker-threads/worker-thread-entry-path'
import { cloudChatBridgeArgs } from '../bridge/cloud-chat-bridge-args'
import { cloudChatThreadsDirectory } from '../bridge/cloud-chat-thread-store'

/** The bridge runs under Orca's own Node. On Windows an ended Codex leaves its cloud turn running,
 *  so Stop could not stop it. */
export function hostRunsCloudChats(platform: NodeJS.Platform = process.platform): boolean {
  return platform !== 'win32' && !isBunStandaloneRuntime()
}

export function supportsCloudChatLocation(location: AgentSessionExecutionLocation): boolean {
  return hostRunsCloudChats() && isNativeLocalLocation(location)
}

/** Plain Node cannot read inside `app.asar`, so a packaged app keeps the bridge beside it. */
function bridgeEntryPath(): string {
  return resolveWorkerThreadEntryPath(
    currentWorkerEntryLayout(__dirname),
    'cloud-chat-bridge-entry.js'
  ).replace(/app\.asar(?=[\\/])/, 'app.asar.unpacked')
}

/** What the host readies before the bridge starts. */
const READY_HOST: Record<CloudChatAgent, (() => Promise<void>) | null> = {
  // The bridge starts Claude's cloud sessions in a terminal of its own.
  'claude-cloud': ensureNodePtySpawnHelperExecutableAsync,
  'codex-cloud': null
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
    await READY_HOST[agent]?.()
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
          bridgeEntryPath(),
          ...cloudChatBridgeArgs.write({
            agent,
            stateDirectory: cloudChatThreadsDirectory(stateDirectory),
            command,
            prefixArgs
          })
        ]
      }
    }
  }
}
