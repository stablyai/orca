import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { z } from 'zod'
import { runKeyedSerializedOperation } from '../../../shared/concurrency/keyed-serialized-operations'
import { getPluginsDataDir } from '../../plugins/discovery/plugin-discovery'
import { PluginSecretsStore } from '../../plugins/storage/plugin-secrets-store'
import { pluginSettingState } from '../../../shared/plugins/contributions/plugin-settings-values'
import {
  runPluginSettingAction,
  resolvePluginSettings
} from '../../plugins/storage/plugin-setting-options'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { isQualifiedPluginKey } from '../../../shared/plugins/frames/plugin-tab-key'
import type { PluginService } from '../../plugins/plugin-service'
import {
  readPluginDeclaredSettings,
  writePluginDeclaredSetting
} from '../../plugins/storage/plugin-declared-settings'

const pluginKeySchema = lazyZodSchema(() =>
  z.string().refine(isQualifiedPluginKey, 'invalid plugin key')
)
const readArgsSchema = lazyZodSchema(() => z.object({ pluginKey: pluginKeySchema }).strict())
const writeArgsSchema = lazyZodSchema(() =>
  z
    .object({ pluginKey: pluginKeySchema, key: z.string().min(1).max(193), value: z.json() })
    .strict()
)

/** The plugin settings Orca's Settings page shows and edits (`contributes.settings`). */
export function registerPluginSettingsHandlers(
  pluginService: PluginService,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  const host = () => ({
    findValidPlugin: (pluginKey: string) => pluginService.findValidPlugin(pluginKey),
    userDataPath: pluginService.options.userDataPath,
    dataChanged: (pluginKey: string, key: string) =>
      pluginService.panelBridge.dataChanged(pluginKey, 'settings', key)
  })
  const vault = (pluginKey: string) =>
    new PluginSecretsStore(getPluginsDataDir(pluginService.options.userDataPath), pluginKey)
  const grantsSecrets = (pluginKey: string) =>
    pluginService.getGrantedCapabilities(pluginKey)?.includes('secrets:own')
  const writes = new Map<string, Promise<void>>()
  ipc.handle('plugins:getSettings', async (_event, args: unknown) => {
    await pluginService.whenReady()
    const { pluginKey } = readArgsSchema.parse(args)
    const plugin = pluginService.findValidPlugin(pluginKey)
    const { fields, actions } = await resolvePluginSettings(pluginService, pluginKey)
    if (!plugin || pluginService.findValidPlugin(pluginKey) !== plugin) {
      return null
    }
    const visible = grantsSecrets(pluginKey) ? fields : fields.filter((field) => !field.secret)
    const snapshot = readPluginDeclaredSettings({ ...host(), fields: visible }, pluginKey)
    if (!snapshot && !actions.length) {
      return null
    }
    const secrets = visible.filter((field) => field.secret)
    const configuredSecrets = secrets.length
      ? vault(pluginKey)
          .configuredKeys()
          .filter((key) => secrets.some((field) => field.key === key))
      : []
    return { ...(snapshot ?? { settings: [], values: {} }), actions, configuredSecrets }
  })
  ipc.handle('plugins:runSettingAction', async (_event, args: unknown) => {
    await pluginService.whenReady()
    const { pluginKey, id } = actionArgsSchema.parse(args)
    return runPluginSettingAction(pluginService, pluginKey, id)
  })
  ipc.handle('plugins:setSettingSecret', async (_event, args: unknown) => {
    const parsed = secretArgsSchema.safeParse(args)
    const denied = { ok: false, error: 'Could not update the secret.' }
    if (!parsed.success) {
      return denied
    }
    const { pluginKey, key, value } = parsed.data
    return runKeyedSerializedOperation(writes, pluginKey, async () => {
      try {
        await pluginService.whenReady()
        const plugin = pluginService.findApprovedPlugin(pluginKey)
        if (!plugin || !grantsSecrets(pluginKey)) {
          return denied
        }
        const { fields } = await resolvePluginSettings(pluginService, pluginKey, key)
        if (pluginService.findApprovedPlugin(pluginKey) !== plugin || !grantsSecrets(pluginKey)) {
          return denied
        }
        const field = fields.find((entry) => entry.key === key)
        if (!field?.secret || (value !== null && value.length > (field.maxLength ?? 10000))) {
          return denied
        }
        const values = readPluginDeclaredSettings({ ...host(), fields }, pluginKey)?.values ?? {}
        const state = pluginSettingState(field, values)
        if (value !== null && (!state.visible || !state.enabled)) {
          return denied
        }
        const store = vault(pluginKey)
        if (!(value === null ? store.delete(key) : store.set(key, value).ok)) {
          return denied
        }
        host().dataChanged(pluginKey, key)
        return { ok: true }
      } catch {
        return denied
      }
    })
  })
  ipc.handle('plugins:setSetting', async (_event, args: unknown) => {
    const { pluginKey, key, value } = writeArgsSchema.parse(args)
    return runKeyedSerializedOperation(writes, pluginKey, async () => {
      await pluginService.whenReady()
      const plugin = pluginService.findValidPlugin(pluginKey)
      const declared = plugin?.manifest.contributes.settings.find(
        (field) => field.key === key.split('/')[0]
      )
      const fields =
        declared && (value === null || !declared.dynamicOptions)
          ? undefined
          : (await resolvePluginSettings(pluginService, pluginKey, key)).fields
      if (!plugin || pluginService.findValidPlugin(pluginKey) !== plugin) {
        return { ok: false, error: 'Plugin unavailable.' }
      }
      return writePluginDeclaredSetting({ ...host(), fields }, pluginKey, key, value)
    })
  })
}
const actionArgsSchema = lazyZodSchema(() =>
  z.strictObject({ pluginKey: pluginKeySchema, id: z.string().min(1).max(64) })
)
const secretArgsSchema = lazyZodSchema(() =>
  z.strictObject({
    pluginKey: pluginKeySchema,
    key: z.string().min(1).max(64),
    value: z.string().min(1).max(10000).nullable()
  })
)
