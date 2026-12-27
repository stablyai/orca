import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import type { BroadcastableWindow } from '../../host/full-window-broadcast-port'
import { randomUUID } from 'node:crypto'
import type { Store } from '../../persistence/loading-store/store'
import type { SparsePreset } from '../../../shared/worktree/create-types'
import {
  normalizeSparsePresetDirectories,
  normalizeSparsePresetName
} from '../../workspaces/creation/sparse-preset-validation'
import {
  SparsePresetValidationError,
  type SparsePresetFailure
} from '../../../shared/worktree/creation/sparse-preset-failure'
import { assertWslMoveProjectWritable } from '../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import { broadcastToFullWindowsOrFallback } from '../../host/full-window-broadcast-port'

export function registerSparsePresetHandlers(
  mainWindow: BroadcastableWindow | null,
  store: Store,
  ipc: IpcHandleRegistrar
): void {
  ipc.handle('sparsePresets:list', (_event, args: { repoId: string }) => {
    return store.parts.sparsePresets.getSparsePresets(args.repoId)
  })

  ipc.handle(
    'sparsePresets:save',
    (
      _event,
      args: { repoId: string; id?: string; name: string; directories: string[] }
    ): SparsePreset | SparsePresetFailure => {
      const repo = store.getRepo(args.repoId)
      if (!repo) {
        throw new Error(`Repo "${args.repoId}" not found`)
      }
      assertWslMoveProjectWritable(store, { repoId: args.repoId })
      let name: string
      let directories: string[]
      try {
        name = normalizeSparsePresetName(args.name)
        directories = normalizeSparsePresetDirectories(args.directories)
      } catch (error) {
        if (error instanceof SparsePresetValidationError) {
          return error.data
        }
        throw error
      }
      const now = Date.now()
      const existing = args.id
        ? store.parts.sparsePresets
            .getSparsePresets(args.repoId)
            .find((preset) => preset.id === args.id)
        : undefined
      const preset: SparsePreset = {
        id: existing?.id ?? randomUUID(),
        repoId: args.repoId,
        name,
        directories,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now
      }
      const saved = store.parts.sparsePresets.saveSparsePreset(preset)
      notifySparsePresetsChanged(mainWindow, args.repoId)
      return saved
    }
  )

  ipc.handle('sparsePresets:remove', (_event, args: { repoId: string; presetId: string }) => {
    const repo = store.getRepo(args.repoId)
    if (!repo) {
      throw new Error(`Repo "${args.repoId}" not found`)
    }
    assertWslMoveProjectWritable(store, { repoId: args.repoId })
    store.parts.sparsePresets.removeSparsePreset(args.repoId, args.presetId)
    notifySparsePresetsChanged(mainWindow, args.repoId)
  })
}

function notifySparsePresetsChanged(mainWindow: BroadcastableWindow | null, repoId: string): void {
  broadcastToFullWindowsOrFallback(mainWindow, 'sparsePresets:changed', { repoId })
}
