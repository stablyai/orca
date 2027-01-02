/**
 * Distros whose bridge project the user opened this session: opening one is what wakes it, so
 * the move prompt may show for it. Renderer memory only; nothing here asks WSL.
 */
import { create } from 'zustand'
import { wslMoveOrchestratorDistroKey } from '../move-status/wsl-move-orchestrator-status'
import { wslMoveDistroOfPath } from '../start-move/wsl-move-scope-rows'

/** `openedAt`: the last open, so a lapsed "Not now" shows again on an open, never by a timer. */
type OpenedState = { opened: ReadonlySet<string>; openedAt: number }

export const useWslBridgeOpenedDistros = create<OpenedState>(() => ({
  opened: new Set(),
  openedAt: 0
}))

/** Notes the distro of an opened project's path; a Windows-drive path wakes no bridge project. */
export function noteWslBridgeProjectOpened(path: string): void {
  const distro = wslMoveDistroOfPath(path)
  if (!distro) {
    return
  }
  const key = wslMoveOrchestratorDistroKey(distro)
  const { opened } = useWslBridgeOpenedDistros.getState()
  useWslBridgeOpenedDistros.setState({
    opened: opened.has(key) ? opened : new Set([...opened, key]),
    openedAt: Date.now()
  })
}
