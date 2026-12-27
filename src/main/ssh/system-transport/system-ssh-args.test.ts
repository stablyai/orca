import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { Store } from '../../persistence/loading-store/store'
import { closeTestStores, createSqliteTestStore } from '../../persistence/persistence-test-harness'
import { SshConnectionStore } from '../targets/ssh-connection-store'
import { buildSshArgs } from './system-ssh-args'

it('sends an imported alias to the edited Host, and to its HostName while only other fields change', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-ssh-args-'))
  onTestFinished(async () => {
    await closeTestStores()
    rmSync(dir, { recursive: true, force: true })
  })
  const targets = new SshConnectionStore(
    createSqliteTestStore(Store, { dataFile: join(dir, 'data.json') })
  )
  const imported = targets.addTarget({
    label: 'prod',
    configHost: 'prod',
    host: '10.0.0.5',
    port: 22,
    username: 'deploy',
    source: 'ssh-config'
  })

  const relabeled = targets.updateTarget(imported.id, {
    label: 'Production',
    host: '10.0.0.5',
    source: 'manual'
  })
  expect(buildSshArgs(relabeled!)).not.toContain('Hostname=10.0.0.5')

  const moved = targets.updateTarget(imported.id, { host: '10.0.0.6', source: 'manual' })
  const args = buildSshArgs(moved!)
  expect(args.slice(args.indexOf('Hostname=10.0.0.6') - 1)).toEqual([
    '-o',
    'Hostname=10.0.0.6',
    '--',
    'deploy@prod'
  ])
})

it('preserves agent socket paths through OpenSSH option parsing', () => {
  const target = {
    id: 'dev',
    label: 'dev',
    host: 'dev',
    port: 22,
    username: 'me',
    systemSshConnectionReuse: false
  }
  expect(buildSshArgs({ ...target, identityAgent: '#socket' })).toContain('IdentityAgent="#socket"')
  expect(
    buildSshArgs({ ...target, identityAgent: '~/Library/Group Containers/1Password/agent.sock' })
  ).toContain('IdentityAgent="~/Library/Group Containers/1Password/agent.sock"')
  expect(buildSshArgs({ ...target, identityAgent: String.raw`\\.\pipe\agent` })).toContain(
    String.raw`IdentityAgent="\\\\.\\pipe\\agent"`
  )
})
