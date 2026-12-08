/**
 * Distros whose bridge project the user opened this session: opening one is what wakes it, so
 * the move prompt may show for it. Renderer memory only; nothing here asks WSL.
 */
import { create } from 'zustand'
import { wslMoveOrchestratorDistroKey } from './wsl-move-orchestrator-status'

/** `openedAt`: the last open, so a lapsed "Not now" shows again on an open, never by a timer. */
type OpenedState = { opened: ReadonlySet<string>; openedAt: number }

export const useWslBridgeOpenedDistros = create<OpenedState>(() => ({
  opened: new Set(),
  openedAt: 0
}))

export function noteWslBridgeDistroOpened(distro: string): void {
  const key = wslMoveOrchestratorDistroKey(distro)
  const { opened } = useWslBridgeOpenedDistros.getState()
  useWslBridgeOpenedDistros.setState({
    opened: opened.has(key) ? opened : new Set([...opened, key]),
    openedAt: Date.now()
  })
}
