import type { EmulatorBridge } from '../../emulator/emulator-bridge'
import { emulatorBindingKey } from '../../../shared/emulator/emulator-pane-binding'

type CleanupParams = { worktree?: string; pane?: string; managedOnly?: boolean }

/** The binding a shutdown names. A removed workspace no longer resolves, yet the session it
 *  started still stops by its exact registered key, so closing its panes leaks no device. */
export async function resolveEmulatorCleanupBindingId(
  resolve: (selector: string) => Promise<string>,
  bridge: Pick<EmulatorBridge, 'getActiveForWorktree'> | null,
  params: CleanupParams
): Promise<string | undefined> {
  if (!params.worktree) {
    return undefined
  }
  try {
    return emulatorBindingKey(await resolve(params.worktree), params.pane)
  } catch (error) {
    const raw = params.worktree.startsWith('id:') ? params.worktree.slice(3) : params.worktree
    const key = emulatorBindingKey(raw, params.pane)
    if (params.managedOnly && bridge?.getActiveForWorktree(key)) {
      return key
    }
    throw error
  }
}
