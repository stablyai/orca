import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import type * as NodeOs from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { Store } from '../../persistence/loading-store/store'
import { closeTestStores, createSqliteTestStore } from '../../persistence/persistence-test-harness'
import { loadUserSshConfig } from '../config/ssh-config-parser'
import { SshConnectionStore } from './ssh-connection-store'

const home = vi.hoisted(() => ({ path: '' }))
vi.mock('node:os', async (importOriginal) => {
  const os = await importOriginal<typeof NodeOs>()
  return { ...os, homedir: () => home.path || os.homedir() }
})

it('preserves saved removals for SSH aliases a restore did not bring back', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-ssh-restore-'))
  home.path = dir
  onTestFinished(async () => {
    await closeTestStores()
    home.path = ''
    rmSync(dir, { recursive: true, force: true })
  })
  const config = join(dir, '.ssh', 'config')
  mkdirSync(join(dir, '.ssh'))
  writeFileSync(config, 'Host build\n  HostName build.example.invalid\nHost backup\n')
  const options = { dataFile: join(dir, 'profile', 'data.json') }
  const store = createSqliteTestStore(Store, options)
  store.parts.sshTargets.addDeletedSshConfigAlias('Build')
  store.parts.sshTargets.addDeletedSshConfigAlias('backup')
  const targets = new SshConnectionStore(store)
  expect(loadUserSshConfig().map(({ host }) => host)).toEqual(['build', 'backup'])

  // The config stops being readable between listing the aliases and confirming Restore.
  rmSync(config)
  mkdirSync(config)
  expect((await targets.importFromSshConfig({ reAdopt: true })).targets).toEqual([])
  await store.flushPendingOrThrowAsync()
  await closeTestStores()
  const reopened = new SshConnectionStore(createSqliteTestStore(Store, options))
  expect(reopened.listSuppressedSshConfigAliases()).toEqual(['Build', 'backup'])

  rmSync(config, { recursive: true })
  writeFileSync(config, 'Host build\n  HostName build.example.invalid\n')
  expect((await reopened.importFromSshConfig({ reAdopt: true })).targets).toMatchObject([
    { configHost: 'build', source: 'ssh-config' }
  ])
  expect(reopened.listSuppressedSshConfigAliases()).toEqual(['backup'])

  writeFileSync(config, 'Host build\n  HostName build.example.invalid\nHost backup\n')
  expect((await reopened.importFromSshConfig()).targets).toEqual([])
  expect(reopened.listTargets().map(({ configHost }) => configHost)).toEqual(['build'])
})
