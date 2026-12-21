// @protected-copy: a plugin language pack must not reword what the person is asked to allow.
import type { BrowserWindow } from 'electron'
import type { Store } from '../../../persistence/loading-store/store'
import { translateMain } from '../../../i18n/main-i18n'
import {
  confirmPluginAction,
  type PluginActionConfirmation
} from '../../consent/plugin-action-confirmation'

type GrantStore = Pick<Store, 'getSettings' | 'updateSettings'>

const granted = (store: GrantStore, pluginId: string): boolean =>
  store.getSettings().pluginAttachmentOpenGrants?.includes(pluginId) === true

/**
 * A plugin's approval says nothing about chat files, so the person confirms the first one it opens,
 * named with its computer, unless they always allowed that plugin before.
 */
export async function confirmPluginAttachmentOpen(input: {
  window: BrowserWindow
  store: GrantStore
  pluginId: string
  pluginName: string
  fileName: string
  hostName: string | null
  signal?: AbortSignal
  /** Throws once the plugin lost its approval, as when it was removed while the person read. */
  assertActive: () => void
}): Promise<PluginActionConfirmation> {
  if (granted(input.store, input.pluginId)) {
    input.assertActive()
    return 'allowed'
  }
  const host =
    input.hostName ?? translateMain('plugins.frameAttachmentOpen.thisComputer', 'this computer')
  const { answer, remember } = await confirmPluginAction(
    input.window,
    {
      confirmLabel: translateMain('plugins.frameAttachmentOpen.open', 'Open'),
      cancelLabel: translateMain('plugins.frameAttachmentOpen.cancel', 'Cancel'),
      message: translateMain(
        'plugins.frameAttachmentOpen.message',
        '{{plugin}} wants to open {{file}} from {{host}}',
        { plugin: input.pluginName, file: input.fileName, host }
      ),
      checkboxLabel: translateMain(
        'plugins.frameAttachmentOpen.alwaysAllow',
        'Always allow chat files for this plugin'
      )
    },
    input.signal
  )
  if (answer !== 'allowed') {
    return answer
  }
  // Why: a grant written after removal would carry over to a later install of the same id.
  input.assertActive()
  if (remember && !granted(input.store, input.pluginId)) {
    const grants = input.store.getSettings().pluginAttachmentOpenGrants ?? []
    input.store.updateSettings({ pluginAttachmentOpenGrants: [...grants, input.pluginId] })
  }
  return answer
}
