import { expect, it, vi } from 'vitest'
import { createUpdaterCollaborators } from '../updater-collaborators'

vi.mock('electron', () => ({ app: { getVersion: () => '1.0.0' } }))
vi.mock('./mac-install-preflight', () => ({ preflightMacInstall: async () => true }))

it('holds an automatic restart when only the backend has running work', async () => {
  const { installer, settings, preparation, status, available } = createUpdaterCollaborators()
  settings.connect({ getAutomaticUpdateMode: () => 'auto' })
  available.offer('2.0.0')
  preparation.connect({
    onBeforeQuit: async () => ({ runningWork: true, wslMove: null, assertConnected() {} })
  })

  await installer.run('automatic')

  expect(status.current).toMatchObject({
    state: 'downloaded',
    version: '2.0.0',
    automaticInstallHeld: true
  })
})
