import type { RuntimePtyController } from '../lifecycle/runtime-pty-controller-contract'

// Allows a cold macOS lsof.
const LIVE_FOLDER_LOOKUP_MS = 1000

/** The folder a running terminal is in; empty when unknown. Bounded so a slow lookup cannot hold a start. */
export async function readLiveTerminalFolder(
  controller: Pick<RuntimePtyController, 'getCwd'> | null,
  ptyId: string
): Promise<string | null | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined
  return await Promise.race([
    controller?.getCwd?.(ptyId).catch(() => null),
    new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), LIVE_FOLDER_LOOKUP_MS)
    })
  ]).finally(() => clearTimeout(timer))
}
