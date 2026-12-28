import { useEffect } from 'react'
import { create } from 'zustand'
import { wslBridgeOfflineRefusal } from '../../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import { wslMoveOrchestratorDistroKey } from './wsl-move-orchestrator-status'

/** By workspace, the distro its offline strip on screen names; errors give way only to a mounted strip. */
export const useWslBridgeOfflineStrips = create<{ shown: Readonly<Record<string, string>> }>(
  () => ({ shown: {} })
)

export function useNoteWslBridgeOfflineStrip(worktreeId: string, distro: string): void {
  useEffect(() => {
    useWslBridgeOfflineStrips.setState(({ shown }) => ({
      shown: { ...shown, [worktreeId]: distro }
    }))
    return () =>
      useWslBridgeOfflineStrips.setState(({ shown }) => {
        const rest = { ...shown }
        delete rest[worktreeId]
        return { shown: rest }
      })
  }, [worktreeId, distro])
}

/** `error` without the lines the workspace's strip already explains; null once none is left. */
export function useErrorBesideWslBridgeOfflineStrip(
  worktreeId: string | null | undefined,
  error: string | null
): string | null {
  const distro = useWslBridgeOfflineStrips((s) => (worktreeId ? s.shown[worktreeId] : undefined))
  if (!distro || error === null) {
    return error
  }
  const key = wslMoveOrchestratorDistroKey(distro)
  const lines = error.split('\n')
  const kept = lines.filter((line) => {
    const refusal = wslBridgeOfflineRefusal(line)
    return !refusal || wslMoveOrchestratorDistroKey(refusal.distro) !== key
  })
  return kept.length === lines.length ? error : kept.join('\n').trim() || null
}
