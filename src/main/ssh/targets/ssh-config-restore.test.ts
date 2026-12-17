import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { getDefaultPersistedState } from '../../../shared/orca-profiles/constants'
import { Store } from '../../persistence/loading-store/store'
import { parseSshConfig } from '../config/ssh-config-parser'
import * as reader from '../config/ssh-config-worker-client'
import { SshConnectionStore } from './ssh-connection-store'

it('preserves a removal through a replacement registry while the old registry restores aliases', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-ssh-restore-'))
  installFakeAppEnvironment({ getPath: () => dir })
  const authority = { readSerializedState: () => undefined, writeSerializedState: () => {} }
  const store = new Store({
    dataFile: join(dir, 'orca-state.json'),
    profileStateAuthority: authority,
    initialAuthorityState: { authority, takeParsedState: () => getDefaultPersistedState(dir) },
    skipLayoutOwnerLoadRepairs: true
  })
  const targets = new SshConnectionStore(store)
  const text = 'Host alpha\n HostName 127.0.0.1\nHost beta\n HostName 127.0.0.2'
  const config = { text, hosts: parseSshConfig(text) }
  const read = vi.spyOn(reader, 'readSshConfigForImport').mockResolvedValue(config)
  try {
    store.addDeletedSshConfigAlias('ALPHA')
    store.addDeletedSshConfigAlias('beta')
    const started = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    read.mockImplementationOnce(async () => {
      started.resolve()
      await resume.promise
      return config
    })
    const importing = targets.importFromSshConfig({ reAdopt: true })
    await started.promise
    const rebound = new SshConnectionStore(store)
    const added = rebound.addTarget({
      label: 'alpha',
      configHost: 'alpha',
      host: '127.0.0.1',
      port: 22,
      username: 'fixture'
    })
    expect(targets.listSuppressedSshConfigAliases()).toEqual(['beta'])
    rebound.removeTarget(added.id)
    resume.resolve()
    await importing
    await targets.refreshSshRouteSnapshot()
    expect(targets.listSuppressedSshConfigAliases()).toEqual(['alpha'])
    expect(targets.listTargets().map((target) => target.configHost)).toEqual(['beta'])
  } finally {
    read.mockRestore()
    await store.freezeWritesAsync()
    rmSync(dir, { recursive: true, force: true })
  }
})
