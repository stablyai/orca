import {
  AGENT_PROMPT_POST_PASTE_SUBMIT_DELAY_MS,
  getTerminalPasteIngestMs
} from '../../../../../../shared/agent-launch/startup/agent-prompt-injection'
import { getRendererAppPlatform } from '@/app-shell/platform/renderer-app-platform'
import { useAppStore } from '@/store/index'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import {
  remotePtyOwnerMachinePlatform,
  type RemotePtyOwnerMachine
} from '@/components/terminal-pane/pty-transport/host-ownership/pty-owner-machine-platform'

/** OS whose PTY ingests the paste: the remote owner's, else this desktop's (local WSL still ingests through ConPTY). */
export function resolvePasteIngestHostPlatform(
  machine: RemotePtyOwnerMachine | null
): NodeJS.Platform {
  if (!machine) {
    return getRendererAppPlatform()
  }
  return (
    remotePtyOwnerMachinePlatform(useAppStore.getState(), readRuntimeStatuses(), machine) ??
    (machine.kind === 'ssh' ? 'linux' : getRendererAppPlatform())
  )
}

/** Wait so a text-less Enter does not race ConPTY/host ingest of the preceding paste (#16680). */
export async function waitForAgentPasteEnterDelay(
  hostPlatform: NodeJS.Platform,
  pasteByteLength: number
): Promise<void> {
  const delayMs =
    AGENT_PROMPT_POST_PASTE_SUBMIT_DELAY_MS +
    getTerminalPasteIngestMs(hostPlatform, pasteByteLength)
  await new Promise<void>((resolve) => setTimeout(resolve, delayMs))
}
