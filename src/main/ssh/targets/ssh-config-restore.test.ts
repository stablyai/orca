import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { getDefaultPersistedState } from '../../../shared/orca-profiles/constants'
import { Store } from '../../persistence/loading-store/store'
import * as parser from '../config/ssh-config-parser'
import * as reader from '../config/ssh-config-worker-client'
import { SshConnectionStore } from './ssh-connection-store'

function createProfile(): Store {
  const dir = mkdtempSync(join(tmpdir(), 'orca-ssh-restore-'))
  installFakeAppEnvironment({ getPath: () => dir })
  const authority = { readSerializedState: () => undefined, writeSerializedState: () => {} }
  const store = new Store({
    dataFile: join(dir, 'orca-state.json'),
    profileStateAuthority: authority,
    initialAuthorityState: { authority, takeParsedState: () => getDefaultPersistedState(dir) },
    skipLayoutOwnerLoadRepairs: true
  })
  onTestFinished(async () => {
    await store.freezeWritesAsync()
    rmSync(dir, { recursive: true, force: true })
  })
  return store
}

function config(text: string) {
  return { text, hosts: parser.parseSshConfig(text) }
}

function holdFirstRead(first: string, next: string) {
  const started = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  const current = vi.spyOn(parser, 'loadUserSshConfigWithText').mockReturnValue(config(first))
  const read = vi.spyOn(reader, 'readSshConfigForImport').mockImplementation(async () => {
    current.mockReturnValue(config(next))
    return config(next)
  })
  read.mockImplementationOnce(async () => {
    started.resolve()
    await resume.promise
    return config(first)
  })
  onTestFinished(() => {
    resume.resolve()
    current.mockRestore()
    read.mockRestore()
  })
  return { started: started.promise, resume: resume.resolve }
}

it('preserves a removal through a replacement registry while the old registry restores aliases', async () => {
  const store = createProfile()
  const targets = new SshConnectionStore(store)
  const text = 'Host alpha\n HostName 127.0.0.1\nHost beta\n HostName 127.0.0.2'
  const held = holdFirstRead(text, text)
  store.addDeletedSshConfigAlias('ALPHA')
  store.addDeletedSshConfigAlias('beta')
  const importing = targets.importFromSshConfig({ reAdopt: true })
  await held.started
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
  held.resume()
  await importing
  await targets.refreshSshRouteSnapshot()
  expect(targets.listSuppressedSshConfigAliases()).toEqual(['alpha'])
  expect(targets.listTargets().map((target) => target.configHost)).toEqual(['beta'])
})

it('applies the newest route to a restored successor without blocking a different profile', async () => {
  const store = createProfile()
  const old = new SshConnectionStore(store)
  const initial = old.addTarget({
    label: 'alpha',
    configHost: 'alpha',
    host: '127.0.0.1',
    port: 22,
    username: 'fixture',
    source: 'ssh-config'
  })
  const held = holdFirstRead(
    'Host alpha\n HostName 127.0.0.2\n IdentityFile old-key\n ProxyCommand old-proxy',
    'Host alpha\n HostName 127.0.0.3\n Port 2222\n IdentityFile new-key\n ProxyCommand new-proxy'
  )
  const pending = old.importFromSshConfig()
  await held.started
  const rebound = new SshConnectionStore(store)
  rebound.removeTarget(initial.id)
  const newer = rebound.importFromSshConfig({ reAdopt: true })
  const other = new SshConnectionStore(createProfile())
  await other.importFromSshConfig()
  await other.refreshSshRouteSnapshot()
  expect(other.listTargets()[0]?.host).toBe('127.0.0.3')
  held.resume()
  await Promise.all([pending, newer])
  await rebound.refreshSshRouteSnapshot()
  expect(rebound.listTargets()[0]?.id).not.toBe(initial.id)
  expect(rebound.listTargets()).toMatchObject([
    {
      configHost: 'alpha',
      host: '127.0.0.3',
      port: 2222,
      identityFile: 'new-key',
      proxyCommand: 'new-proxy'
    }
  ])
})

it('keeps later removals suppressed when a failed read releases a queued restore', async () => {
  const store = createProfile()
  const old = new SshConnectionStore(store)
  const target = old.addTarget({ label: 'alpha', host: 'alpha', port: 22, username: 'fixture' })
  store.addDeletedSshConfigAlias('beta')
  const current = vi
    .spyOn(parser, 'loadUserSshConfigWithText')
    .mockReturnValue(config('Host alpha\nHost beta'))
  const read = vi
    .spyOn(reader, 'readSshConfigForImport')
    .mockResolvedValue(config('Host alpha\nHost beta'))
  onTestFinished(() => {
    current.mockRestore()
    read.mockRestore()
  })
  const failure = Promise.withResolvers<never>()
  read.mockReturnValueOnce(failure.promise)
  const pending = old.importFromSshConfig({ reAdopt: true })
  const rebound = new SshConnectionStore(store)
  const queued = rebound.importFromSshConfig({ reAdopt: true })
  rebound.removeTarget(target.id)
  failure.reject(new Error('config unavailable'))
  await expect(pending).rejects.toThrow('config unavailable')
  await queued
  await rebound.refreshSshRouteSnapshot()
  expect(rebound.listSuppressedSshConfigAliases()).toEqual(['alpha'])
  expect(rebound.listTargets().map((target) => target.configHost)).toEqual(['beta'])
})

it('leaves a directly added config successor untouched by an older read', async () => {
  const store = createProfile()
  const old = new SshConnectionStore(store)
  const alias = {
    label: 'alpha',
    configHost: 'alpha',
    username: 'fixture',
    source: 'ssh-config' as const
  }
  const initial = old.addTarget({ ...alias, host: '127.0.0.1', port: 22 })
  const held = holdFirstRead(
    'Host alpha\n HostName 127.0.0.2\n IdentityFile old-key\n ProxyCommand old-proxy',
    ''
  )
  const pending = old.importFromSshConfig()
  await held.started
  const rebound = new SshConnectionStore(store)
  rebound.removeTarget(initial.id)
  const replacement = rebound.addTarget({
    ...alias,
    host: '127.0.0.3',
    port: 2222,
    identityFile: 'new-key',
    proxyCommand: 'new-proxy'
  })
  held.resume()
  expect(await pending).toMatchObject({ targets: [], skippedConflicts: 1 })
  await rebound.refreshSshRouteSnapshot()
  expect(rebound.listTargets()).toEqual([replacement])
})

it('preserves an edit to the same target until the next fresh sync', async () => {
  const store = createProfile()
  const old = new SshConnectionStore(store)
  const initial = old.addTarget({
    label: 'alpha',
    configHost: 'alpha',
    host: '127.0.0.1',
    port: 22,
    username: 'fixture',
    source: 'ssh-config'
  })
  old.addTarget({
    label: 'beta',
    configHost: 'beta',
    host: '127.0.0.1',
    port: 22,
    username: 'fixture',
    source: 'ssh-config'
  })
  const held = holdFirstRead(
    'Host alpha\n HostName 127.0.0.2\n IdentityFile old-key\n ProxyCommand old-proxy\nHost beta\n HostName 127.0.0.5',
    'Host alpha\n HostName 127.0.0.4'
  )
  const pending = old.importFromSshConfig()
  await held.started
  const rebound = new SshConnectionStore(store)
  const edit = { host: '127.0.0.3', port: 2222, identityFile: 'new-key', proxyCommand: 'new-proxy' }
  rebound.updateTarget(initial.id, edit)
  held.resume()
  expect(await pending).toMatchObject({ targets: [{ configHost: 'beta' }], skippedConflicts: 1 })
  expect(rebound.getTarget(initial.id)).toMatchObject(edit)
  expect(await rebound.importFromSshConfig()).toMatchObject({
    targets: [{ host: '127.0.0.4' }],
    skippedConflicts: 0
  })
  expect(await rebound.importFromSshConfig()).toMatchObject({ targets: [], skippedConflicts: 0 })
  await rebound.refreshSshRouteSnapshot()
  expect(rebound.getTarget(initial.id)?.host).toBe('127.0.0.4')
})

it('shares only unstarted refreshes before a profile write and recovers after their failure', async () => {
  const store = createProfile()
  const old = new SshConnectionStore(store)
  const held = holdFirstRead('', 'Host alpha\n HostName 127.0.0.3')
  const active = old.refreshSshRouteSnapshot()
  await held.started
  vi.mocked(reader.readSshConfigForImport).mockRejectedValueOnce(new Error('unavailable'))
  const first = old.refreshSshRouteSnapshot()
  const second = old.refreshSshRouteSnapshot()
  const rebound = new SshConnectionStore(store)
  const writing = rebound.importFromSshConfig()
  const after = old.refreshSshRouteSnapshot()
  held.resume()
  const results = await Promise.allSettled([first, second])
  expect((await active).configHosts).toEqual([])
  await writing
  expect((await after).configHosts).toEqual([{ host: 'alpha', hostname: '127.0.0.3' }])
  await rebound.refreshSshRouteSnapshot()
  expect(rebound.listTargets()[0]?.host).toBe('127.0.0.3')
  expect(results.map((result) => result.status)).toEqual(['rejected', 'rejected'])
})

it('protects a saved edit from an import waiting behind another registry', async () => {
  const store = createProfile()
  const old = new SshConnectionStore(store)
  const initial = old.addTarget({
    label: 'alpha',
    configHost: 'alpha',
    host: '127.0.0.1',
    port: 22,
    username: 'fixture',
    source: 'ssh-config'
  })
  const held = holdFirstRead('', 'Host alpha\n HostName 127.0.0.2')
  const active = old.refreshSshRouteSnapshot()
  await held.started
  const rebound = new SshConnectionStore(store)
  const pending = rebound.importFromSshConfig()
  old.updateTarget(initial.id, { port: 2222 })
  held.resume()
  await active
  expect(await pending).toMatchObject({ targets: [], skippedConflicts: 1 })
  expect(rebound.getTarget(initial.id)?.port).toBe(2222)
  expect(await rebound.importFromSshConfig()).toMatchObject({
    targets: [{ port: 22 }],
    skippedConflicts: 0
  })
  await rebound.refreshSshRouteSnapshot()
})

it('allows queued imports to advance a route through a passphrase hint update', async () => {
  const store = createProfile()
  const old = new SshConnectionStore(store)
  const initial = old.addTarget({
    label: 'alpha',
    configHost: 'alpha',
    host: '127.0.0.1',
    port: 22,
    username: 'fixture',
    source: 'ssh-config'
  })
  const held = holdFirstRead('Host alpha\n HostName 127.0.0.2', 'Host alpha\n HostName 127.0.0.3')
  const active = old.importFromSshConfig()
  await held.started
  const rebound = new SshConnectionStore(store)
  const pending = rebound.importFromSshConfig()
  old.updateTarget(initial.id, { lastRequiredPassphrase: true })
  held.resume()
  await active
  expect(await pending).toMatchObject({
    targets: [{ host: '127.0.0.3', lastRequiredPassphrase: true }],
    skippedConflicts: 0
  })
  await rebound.refreshSshRouteSnapshot()
})

it.each(['existing', 'removed', 'new'])(
  'rejects stale config before changing a %s target',
  async (mode) => {
    const store = createProfile()
    const registry = new SshConnectionStore(store)
    if (mode !== 'new') {
      const target = registry.addTarget({
        label: 'alpha',
        configHost: 'alpha',
        source: 'ssh-config',
        host: '127.0.0.1',
        port: 22,
        username: 'fixture'
      })
      if (mode === 'removed') {
        registry.removeTarget(target.id)
      }
    }
    const before = structuredClone(registry.listTargets())
    const held = holdFirstRead('Host alpha\n HostName 127.0.0.2', '')
    const pending = registry.importFromSshConfig({ reAdopt: true })
    await held.started
    vi.mocked(parser.loadUserSshConfigWithText).mockReturnValue(config(''))
    held.resume()
    await expect(pending).rejects.toThrow('SSH config changed')
    expect(registry.listSuppressedSshConfigAliases()).toEqual(mode === 'removed' ? ['alpha'] : [])
    await registry.importFromSshConfig()
    expect(registry.listTargets()).toEqual(before)
  }
)

it('leaves a restore for the next requester when its window closes during the read', async () => {
  const store = createProfile()
  const registry = new SshConnectionStore(store)
  store.addDeletedSshConfigAlias('alpha')
  const held = holdFirstRead('Host alpha', 'Host alpha')
  const controller = new AbortController()
  const pending = registry.importFromSshConfig(
    { reAdopt: true },
    { isCurrent: () => true, signal: controller.signal }
  )
  await held.started
  controller.abort()
  await expect(pending).rejects.toThrow('cancelled')
  expect(registry.listTargets()).toEqual([])
  expect(registry.listSuppressedSshConfigAliases()).toEqual(['alpha'])
  const next = new SshConnectionStore(store)
  expect(await next.importFromSshConfig({ reAdopt: true })).toMatchObject({
    targets: [{ configHost: 'alpha' }]
  })
  await next.refreshSshRouteSnapshot()
})

it('reports a manual conversion only to the import that raced it', async () => {
  const targets = new SshConnectionStore(createProfile())
  const initial = targets.addTarget({
    label: 'alpha',
    configHost: 'alpha',
    host: '127.0.0.1',
    port: 22,
    username: 'fixture',
    source: 'ssh-config'
  })
  const text = 'Host alpha\n HostName 127.0.0.2'
  const held = holdFirstRead(text, text)
  const pending = targets.importFromSshConfig()
  await held.started
  targets.updateTarget(initial.id, { source: 'manual', host: '127.0.0.3' })
  held.resume()
  expect(await pending).toMatchObject({ targets: [], skippedConflicts: 1 })
  expect(await targets.importFromSshConfig()).toMatchObject({ targets: [], skippedConflicts: 0 })
  expect(targets.getTarget(initial.id)).toMatchObject({ source: 'manual', host: '127.0.0.3' })
})
