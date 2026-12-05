import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from './lazy-ipc-handle-group'
import type {
  ShortcutConnectResult,
  ShortcutConnectionStatus,
  ShortcutStoryPreviewResult
} from '../../shared/shortcut/shortcut-story-preview'
import {
  connectShortcut,
  disconnectShortcut,
  getShortcutConnectionStatus,
  getShortcutStoryPreview
} from '../shortcut/shortcut-story-preview'

function parseConnectArgs(value: unknown): string | null {
  return value &&
    typeof value === 'object' &&
    'apiToken' in value &&
    typeof value.apiToken === 'string'
    ? value.apiToken
    : null
}

function parsePreviewArgs(
  value: unknown
): { storyId: number; workspaceSlug: string | null } | null {
  if (!value || typeof value !== 'object' || !('storyId' in value)) {
    return null
  }
  const { storyId } = value
  if (typeof storyId !== 'number' || !Number.isSafeInteger(storyId) || storyId < 1) {
    return null
  }
  const slug = 'workspaceSlug' in value ? value.workspaceSlug : null
  return { storyId, workspaceSlug: typeof slug === 'string' ? slug.toLowerCase() : null }
}

export function registerShortcutHandlers(ipc: IpcHandleRegistrar = ipcMain): void {
  ipc.handle('shortcut:status', (): Promise<ShortcutConnectionStatus> =>
    getShortcutConnectionStatus()
  )
  ipc.handle('shortcut:connect', async (_event, args: unknown): Promise<ShortcutConnectResult> => {
    const token = parseConnectArgs(args)
    return token === null ? { ok: false, error: 'invalid-token' } : connectShortcut(token)
  })
  ipc.handle('shortcut:disconnect', (): Promise<void> => disconnectShortcut())
  ipc.handle(
    'shortcut:getStoryPreview',
    async (_event, args: unknown): Promise<ShortcutStoryPreviewResult> => {
      const parsed = parsePreviewArgs(args)
      return parsed ? getShortcutStoryPreview(parsed) : { kind: 'failed' }
    }
  )
}
