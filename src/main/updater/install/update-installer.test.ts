import { expect, it, vi } from 'vitest'
import { createUpdaterCollaborators } from '../updater-collaborators'

vi.mock('electron', () => ({ app: { getVersion: () => '1.0.0' } }))
vi.mock('./mac-install-preflight', () => ({ preflightMacInstall: async () => true }))

it.each(['before restart', 'during the window save'])(
  'holds an automatic restart for backend work that starts %s',
  async (when) => {
    let runningWork = when === 'before restart'
    const { installer, settings, preparation, status, available } = createUpdaterCollaborators()
    settings.connect({ getAutomaticUpdateMode: () => 'auto' })
    available.offer('2.0.0')
    preparation.connect({
      createBackendCheck: () => ({
        read: async () => ({ runningWork, chatMove: false, wslMove: null }),
        assertConnected() {}
      })
    })
    vi.spyOn(preparation, 'prepareRenderer').mockImplementation(async () => {
      runningWork = true
      return true
    })

    await installer.run('automatic')

    expect(status.current).toMatchObject({
      state: 'downloaded',
      version: '2.0.0',
      automaticInstallHeld: true
    })
  }
)
