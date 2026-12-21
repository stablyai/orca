import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'

const { confirmPluginAction } = vi.hoisted(() => ({
  confirmPluginAction: vi.fn(async () => ({ answer: 'allowed' as const, remember: true }))
}))
vi.mock('../../consent/plugin-action-confirmation', () => ({ confirmPluginAction }))
vi.mock('../../../i18n/main-i18n', () => ({ translateMain: (_key: string, text: string) => text }))

const { confirmPluginAttachmentOpen } = await import('./plugin-attachment-open-consent')

let settings: ReturnType<typeof getDefaultSettings>
const store = {
  getSettings: () => settings,
  updateSettings: (next: Partial<typeof settings>) => {
    settings = { ...settings, ...next }
    return settings
  }
}
const ask = (assertActive: () => void = () => {}) =>
  confirmPluginAttachmentOpen({
    // The window only reaches the mocked dialog.
    window: Object.create(null),
    store,
    pluginId: 'acme.files',
    pluginName: 'Acme',
    fileName: 'report.pdf',
    hostName: 'build-box',
    assertActive
  })

beforeEach(() => {
  settings = getDefaultSettings('/home/test')
  confirmPluginAction.mockClear()
})

describe('attachment.open consent', () => {
  it('remembers "Always allow" for the plugin and then asks no more', async () => {
    await expect(ask()).resolves.toBe('allowed')
    expect(settings.pluginAttachmentOpenGrants).toEqual(['acme.files'])
    await expect(ask()).resolves.toBe('allowed')
    expect(confirmPluginAction).toHaveBeenCalledTimes(1)
  })

  it('refuses a remembered plugin that lost its approval, before anything is read', async () => {
    settings = { ...settings, pluginAttachmentOpenGrants: ['acme.files'] }
    await expect(
      ask(() => {
        throw new Error('plugin is no longer approved')
      })
    ).rejects.toThrow('plugin is no longer approved')
    expect(confirmPluginAction).not.toHaveBeenCalled()
  })

  it('keeps no grant for a plugin removed while the person read the question', async () => {
    await expect(
      ask(() => {
        throw new Error('plugin is no longer approved')
      })
    ).rejects.toThrow('plugin is no longer approved')
    expect(settings.pluginAttachmentOpenGrants).toBeUndefined()
  })
})
