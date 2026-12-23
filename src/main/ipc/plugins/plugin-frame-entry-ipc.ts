import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { PluginFrameEntry } from '../../../shared/plugins/frames/plugin-frame-bridge'
import type { Store } from '../../persistence/loading-store/store'
import type { PluginService } from '../../plugins/plugin-service'
import { bindPluginPanelOwnerLifecycle } from '../../plugins/panels/panel-lifetime/plugin-panel-owner-lifecycle'
import { preparePluginFrameGuest } from '../../plugins/panels/guest-isolation/plugin-frame-guest-sessions'
import { isPluginFrameIsolationEnabled } from '../../plugins/panels/guest-isolation/plugin-frame-isolation'
import {
  notePluginFrameTheme,
  pluginFrameThemeSchema
} from '../../plugins/panels/guest-isolation/plugin-frame-theme-snapshot'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { rendererPanelOwner } from './plugin-panel-owner-key'

const readPanelEntryArgsSchema = lazyZodSchema(() =>
  z.object({
    pluginKey: z.string().min(1),
    panelId: z.string().min(1),
    theme: pluginFrameThemeSchema.optional()
  })
)

const readCustomEditorEntryArgsSchema = lazyZodSchema(() =>
  z.object({
    pluginKey: z.string().min(1),
    editorId: z.string().min(1),
    theme: pluginFrameThemeSchema.optional()
  })
)

const readTaskSourceEntryArgsSchema = lazyZodSchema(() =>
  z.object({
    pluginKey: z.string().min(1),
    sourceId: z.string().min(1),
    theme: pluginFrameThemeSchema.optional()
  })
)

export { rendererPanelOwner }

type FrameRequest = { pluginKey: string; surface: 'panel' | 'editor' | 'taskSource'; id: string }

/** Desktop frame entries: an isolated guest, or (kill switch off) the srcdoc iframe document. */
export function registerPluginFrameEntryHandlers(
  store: Pick<Store, 'getSettings'>,
  pluginService: PluginService,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  const openFrameEntry = async (
    sender: IpcMainInvokeEvent['sender'],
    frame: FrameRequest
  ): Promise<PluginFrameEntry | null> => {
    const ownerKey = rendererPanelOwner(sender.id)
    const ownerLease = bindPluginPanelOwnerLifecycle(sender, () =>
      pluginService.panels.revokeOwner(ownerKey)
    )
    await pluginService.whenReady()
    const isolated = isPluginFrameIsolationEnabled(store.getSettings())
    // Why no shell for guests: the guest loads (and main verifies) its own document.
    const options = { shell: !isolated }
    const { pluginKey, id } = frame
    const isCurrent = ownerLease.isCurrent
    // Why not revoke on a stale load: the owner key may already belong to a successor document.
    const entry =
      frame.surface === 'panel'
        ? await pluginService.panels.open(ownerKey, pluginKey, id, isCurrent, options)
        : frame.surface === 'taskSource'
          ? await pluginService.panels.openTaskSource(ownerKey, pluginKey, id, isCurrent, options)
          : await pluginService.panels.openCustomEditor(ownerKey, pluginKey, id, isCurrent, options)
    if (!entry || !isolated) {
      return entry
    }
    const guest = await preparePluginFrameGuest(pluginKey, frame.surface, id)
    if (!guest) {
      // Fail closed: with isolation on, the srcdoc iframe is never a fallback for a setup failure.
      pluginService.panels.revokeSession(ownerKey, entry.sessionToken)
      return null
    }
    return { ...entry, guest }
  }

  ipc.handle('plugins:readPanelEntry', (event, args: unknown) => {
    const parsed = readPanelEntryArgsSchema.parse(args)
    notePluginFrameTheme(parsed.theme)
    return openFrameEntry(event.sender, {
      pluginKey: parsed.pluginKey,
      surface: 'panel',
      id: parsed.panelId
    })
  })

  ipc.handle('plugins:readTaskSourceEntry', (event, args: unknown) => {
    const parsed = readTaskSourceEntryArgsSchema.parse(args)
    notePluginFrameTheme(parsed.theme)
    return openFrameEntry(event.sender, {
      pluginKey: parsed.pluginKey,
      surface: 'taskSource',
      id: parsed.sourceId
    })
  })

  ipc.handle('plugins:readCustomEditorEntry', (event, args: unknown) => {
    const parsed = readCustomEditorEntryArgsSchema.parse(args)
    notePluginFrameTheme(parsed.theme)
    return openFrameEntry(event.sender, {
      pluginKey: parsed.pluginKey,
      surface: 'editor',
      id: parsed.editorId
    })
  })
}
