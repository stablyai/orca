import type { z } from 'zod'
import type { RpcContext } from '../../core'
import type { TerminalCreateParams } from '../../../../../shared/rpc-contract/terminal/terminal-unary-params'
import {
  windowTabCreateReply,
  windowTabStartOptions
} from '../../../terminal/launch/window-tab-start-inputs'
import { terminalImageViewerSupported } from '../../../terminal/launch/terminal-image-viewer-env'

export function createWindowTabTerminal(
  params: z.infer<typeof TerminalCreateParams>,
  context: RpcContext
) {
  // Only transport-proven local IPC owns these host tabs; paired viewers create tabs on their own hosts.
  if (
    context.caller?.kind !== 'desktop' ||
    !params.worktree?.startsWith('id:') ||
    !params.tabId ||
    !params.leafId
  ) {
    throw new Error('host_not_owned')
  }
  const started = context.runtime.parts.launches.startWindowTabTerminal(
    params.worktree.slice('id:'.length),
    { tabId: params.tabId, leafId: params.leafId },
    {
      command: params.command,
      checkResume: 'command',
      ...(params.cwd ? { cwd: params.cwd } : {}),
      ...(params.shell ? { shellOverride: params.shell } : {}),
      startupCommandDelivery: params.startupCommandDelivery,
      env: params.env,
      envToDelete: params.envToDelete,
      ...(params.launchConfig ? { launchConfig: params.launchConfig } : {}),
      ...(params.resumeProviderSession
        ? { resumeProviderSession: params.resumeProviderSession }
        : {}),
      ...(params.launchToken ? { launchToken: params.launchToken } : {}),
      ...(params.launchAgent ? { launchAgent: params.launchAgent } : {}),
      ...(params.trustWorktreeId ? { trustWorktreeId: params.trustWorktreeId } : {}),
      ...windowTabStartOptions(params),
      terminalImageViewerSupported: terminalImageViewerSupported(context)
    }
  )
  // One call writes the tab and starts it: its refusal or failed start answers with a frame.
  return windowTabCreateReply(started)
}
