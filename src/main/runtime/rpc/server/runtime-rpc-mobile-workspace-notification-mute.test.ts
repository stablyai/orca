import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { Store } from '../../../persistence/loading-store/store'
import {
  closeTestStores,
  createSqliteTestStore
} from '../../../persistence/persistence-test-harness'
import { OrcaRuntimeService } from '../../orca-runtime'
import { RpcDispatcher } from '../dispatcher'
import { CLIENT_UI_METHODS } from '../methods/client-state/client-ui'

it('lets a paired phone update one workspace mute without replacing the others', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'orca-mobile-workspace-mute-'))
  try {
    const store = createSqliteTestStore(Store, { dataFile: join(directory, 'state.json') })
    store.updateUI({ notificationsMutedByWorktree: { existing: true } })
    const dispatcher = new RpcDispatcher({
      runtime: new OrcaRuntimeService(store),
      methods: CLIENT_UI_METHODS
    })
    const setMuted = async (muted: boolean) => {
      const reply = await dispatcher.dispatch(
        {
          id: 'workspace-mute',
          authToken: '',
          method: 'ui.setWorkspaceNotificationMuted',
          params: { worktreeId: 'target', muted }
        },
        { callerScope: { kind: 'mobile' }, clientKind: 'mobile', pairedDeviceId: 'phone' }
      )
      expect(reply.ok ? 'ok' : reply.error.code).toBe('ok')
    }

    await setMuted(true)
    expect(store.getUI().notificationsMutedByWorktree).toEqual({ existing: true, target: true })

    await setMuted(false)
    expect(store.getUI().notificationsMutedByWorktree).toEqual({ existing: true })
  } finally {
    await closeTestStores()
    rmSync(directory, { recursive: true, force: true })
  }
})
