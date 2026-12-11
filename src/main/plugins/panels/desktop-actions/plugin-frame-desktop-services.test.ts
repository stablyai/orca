import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PLUGIN_OPEN_HTTP_LINK_CHANNEL } from '../../../../shared/plugins/view/plugin-view-protocol'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'

const { openExternal, send, hostWindow } = vi.hoisted(() => {
  const send = vi.fn()
  return {
    openExternal: vi.fn(async () => {}),
    send,
    hostWindow: {
      id: 1,
      once: vi.fn(),
      isDestroyed: () => false,
      webContents: { send, isDestroyed: () => false }
    }
  }
})

vi.mock('electron', () => ({
  app: { getPath: () => '' },
  dialog: {},
  shell: { openExternal },
  webContents: { fromId: () => ({ isDestroyed: () => false }) },
  BrowserWindow: { fromWebContents: () => hostWindow }
}))
vi.mock('../../../i18n/main-i18n', () => ({ translateMain: (_key: string, text: string) => text }))
vi.mock('./plugin-external-open-consent', () => ({
  confirmPluginExternalOpen: async () => 'allowed'
}))
vi.mock('../../consent/plugin-action-confirmation', () => ({
  canConfirmInWindow: () => true,
  confirmPluginAction: async () => ({ answer: 'allowed' })
}))
vi.mock('../../consent/plugin-confirmation-copy', () => ({ pluginConfirmationCopy: () => ({}) }))

const { installPluginDesktopFrameServices, getPluginDesktopFrameServices } =
  await import('./plugin-frame-desktop-services')

const store = { getSettings: () => getDefaultSettings('/home/test'), updateSettings: vi.fn() }
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the services touch only the window's id, close event, liveness and webContents.
installPluginDesktopFrameServices(hostWindow as unknown as Electron.BrowserWindow, store)

const linkClick = { metaKey: false, ctrlKey: false, shiftKey: false }

async function openFromFrame(url: string, click?: typeof linkClick): Promise<{ opened: boolean }> {
  return getPluginDesktopFrameServices()!.openExternal('acme.plugin', url, {
    assertActive: () => {},
    callerWebContentsId: 7,
    ...(click ? { click } : {})
  })
}

describe('plugin shell.openExternal link routing', () => {
  beforeEach(() => {
    openExternal.mockClear()
    send.mockClear()
  })

  it('hands a Link click to the calling window for the link setting to route', async () => {
    await expect(openFromFrame(' https:github.com/acme', linkClick)).resolves.toEqual({
      opened: true
    })
    // Parsed: the renderer takes only canonical http(s)://.
    expect(send).toHaveBeenCalledWith(PLUGIN_OPEN_HTTP_LINK_CHANNEL, {
      url: 'https://github.com/acme',
      click: linkClick
    })
    expect(openExternal).not.toHaveBeenCalled()
  })

  it('opens a frame call without a click in the system browser', async () => {
    await openFromFrame('https://github.com/login/device')
    expect(openExternal).toHaveBeenCalledWith('https://github.com/login/device')
    expect(send).not.toHaveBeenCalled()
  })
})

describe('plugin confirmation gate loading', () => {
  it('retries the gate import after a failed load instead of caching the rejection', async () => {
    const confirmDelete = () =>
      getPluginDesktopFrameServices()!.confirm(
        'gate.plugin',
        {
          kind: 'automation.delete',
          automation: { id: 'a1', name: 'Nightly', project: null, workspace: null, schedule: '' }
        },
        { assertActive: () => {}, callerWebContentsId: 7 }
      )
    vi.doMock('../../consent/plugin-confirmation-gate', () => {
      throw new Error('simulated chunk load failure')
    })
    await expect(confirmDelete()).rejects.toThrow()

    vi.doUnmock('../../consent/plugin-confirmation-gate')
    await expect(confirmDelete()).resolves.toBe('allowed')
  })
})
