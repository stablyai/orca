import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { PROJECT_SCOPE_DENIAL } from '../../../../shared/remote-runtime/pairing/project-scoped-method-names'
import type { RuntimeClientEvent } from '../../../../shared/remote-runtime/session-graph/runtime-client-events'
import { addLocalRepoFromPath } from '../../../ipc/repos/local-repo-registration'
import { Store } from '../../../persistence/loading-store/store'
import {
  closeTestStores,
  createSqliteTestStore
} from '../../../persistence/persistence-test-harness'
import { OrcaRuntimeService } from '../../orca-runtime'
import { PROJECT_SCOPED_METHOD_NAMES } from '../callers/project-scoped-methods'
import { denyRpcMethodForCaller } from '../callers/rpc-caller-scope'
import { eraseRpcMethods, isStreamingMethod } from '../core'
import { RpcDispatcher } from '../dispatcher'
import { ALL_RPC_METHODS } from '../methods/rpc-method-registry'
import type { DeviceEntry } from '../server/pairing/device-entry'
import { projectScopeOfDevice } from '../server/pairing/device-project-access'
import { callerScopeOf } from '../server/pairing/device-principal'
import { DeviceRegistry } from '../server/pairing/device-registry'
import { DEVICE_REGISTRY_FILENAME } from '../server/pairing/mobile-pairing-files'
import { admitRuntimeClientRelay } from '../server/runtime-client-relay-admission'
import { admitProjectScopedCall } from './project-scoped-call-admission'

// Two people paired to one host, each given one project: the real store, runtime, registry and
// dispatcher, so every refusal below is the one a paired client's request meets.
let sandbox: string
let store: Store
let runtime: OrcaRuntimeService
let dispatcher: RpcDispatcher
let registry: DeviceRegistry
let alpha: { id: string; path: string; worktree: string }
let beta: { id: string; path: string; worktree: string }
let alice: DeviceEntry
let bob: DeviceEntry

async function addFolderProject(path: string) {
  const added = await addLocalRepoFromPath(store, path, 'folder')
  if ('error' in added) {
    throw new Error(added.error)
  }
  const repo = store.getRepos().find((row) => row.path === path)!
  return { id: repo.id, path: repo.path, worktree: `id:${repo.id}::${repo.path}` }
}

function sharedWith(repoIds: string[]) {
  return { projectAccess: { kind: 'projects' as const, repoIds } }
}

function optionsOf(device: DeviceEntry) {
  const row = registry.getDevice(device.deviceId) ?? device
  return {
    callerScope: callerScopeOf(row, false, registry),
    pairedDeviceId: device.deviceId,
    clientKind: 'runtime' as const,
    connectionId: `connection-${device.deviceId}`
  }
}

async function call(device: DeviceEntry, method: string, params: unknown = {}) {
  const response = await dispatcher.dispatch(
    { id: 'r', authToken: '', method, params },
    optionsOf(device)
  )
  return response.ok ? { ok: true as const, result: response.result } : response.error
}

const Read = z.object({ result: z.looseObject({ content: z.string() }) })
const Frame = z.record(z.string(), z.unknown())

function contentOf(answer: Awaited<ReturnType<typeof call>>): string | null {
  const read = Read.safeParse(answer)
  return read.success ? read.data.result.content : null
}

async function repoIdsListed(device: DeviceEntry): Promise<string[]> {
  const answer = await call(device, 'repo.list')
  if (!('ok' in answer)) {
    throw new Error(`repo.list refused: ${JSON.stringify(answer)}`)
  }
  return z
    .object({ repos: z.array(z.looseObject({ id: z.string() })) })
    .parse(answer.result)
    .repos.map((repo) => repo.id)
}

function stream(device: DeviceEntry, method: string, params: unknown = {}) {
  const frames: Record<string, unknown>[] = []
  const done = dispatcher.dispatchStreamingObjects(
    { id: 's', authToken: '', method, params },
    (response) => {
      frames.push(response.ok ? Frame.parse(response.result) : { error: response })
    },
    optionsOf(device)
  )
  return { frames, done }
}

const FORBIDDEN = { code: 'forbidden' }

// Links a collaborator could plant (or find) inside a shared project, pointing at its sibling. Only
// the tests that read them make them: Windows needs a privilege to create symlinks.
async function plantLinksToSibling() {
  await symlink(join(sandbox, 'beta', 'b.txt'), join(sandbox, 'alpha', 'link.txt'))
  await symlink(join(sandbox, 'beta'), join(sandbox, 'alpha', 'escape'))
}

beforeEach(async () => {
  sandbox = await realpath(await mkdtemp(join(tmpdir(), 'orca-project-sharing-')))
  await mkdir(join(sandbox, 'alpha', 'src'), { recursive: true })
  await mkdir(join(sandbox, 'beta'), { recursive: true })
  await writeFile(join(sandbox, 'alpha', 'src', 'a.txt'), 'alpha source')
  await writeFile(join(sandbox, 'beta', 'b.txt'), 'beta secret')

  store = createSqliteTestStore(Store, { dataFile: join(sandbox, 'profile', 'data.json') })
  runtime = new OrcaRuntimeService(store)
  dispatcher = new RpcDispatcher({ runtime, methods: ALL_RPC_METHODS })
  alpha = await addFolderProject(join(sandbox, 'alpha'))
  beta = await addFolderProject(join(sandbox, 'beta'))
  await mkdir(join(sandbox, 'alpha', '.git'))
  await writeFile(join(sandbox, 'alpha', '.git', 'config'), '[remote "origin"]\nurl = secret')

  registry = new DeviceRegistry(join(sandbox, 'registry'))
  alice = registry.addDevice('Alice laptop', 'runtime', 'network', [], sharedWith([alpha.id]))
  bob = registry.addDevice('Bob laptop', 'runtime', 'network', [], sharedWith([beta.id]))
})

afterEach(async () => {
  await closeTestStores()
  await rm(sandbox, { recursive: true, force: true, maxRetries: 3 })
})

describe('two pairings, each given one project', () => {
  it('lists and reads only its own project, and refuses the other by id or path', async () => {
    expect(await repoIdsListed(alice)).toEqual([alpha.id])
    expect(await repoIdsListed(bob)).toEqual([beta.id])

    const listed = await call(alice, 'worktree.list', {})
    expect(listed).toMatchObject({ ok: true })
    const rows = z
      .object({ result: z.object({ worktrees: z.array(z.looseObject({ repoId: z.string() })) }) })
      .parse(listed).result.worktrees
    expect(rows.map((row) => row.repoId)).toEqual([alpha.id])

    const read = (who: DeviceEntry, worktree: string, relativePath: string) =>
      call(who, 'files.read', { worktree, relativePath })
    expect(contentOf(await read(alice, alpha.worktree, 'src/a.txt'))).toBe('alpha source')
    expect(contentOf(await read(bob, beta.worktree, 'b.txt'))).toBe('beta secret')
    expect(await read(alice, beta.worktree, 'b.txt')).toMatchObject(FORBIDDEN)
    expect(await read(bob, alpha.worktree, 'src/a.txt')).toMatchObject(FORBIDDEN)
    // The sibling named by path, by bare repo id and by repo selector.
    expect(await read(alice, beta.path, 'b.txt')).toMatchObject(FORBIDDEN)
    expect(await read(alice, `path:${beta.path}`, 'b.txt')).toMatchObject(FORBIDDEN)
    expect(await call(alice, 'repo.show', { repo: beta.id })).toMatchObject(FORBIDDEN)
    expect(await call(alice, 'worktree.list', { repo: beta.id })).toMatchObject(FORBIDDEN)
  })

  it('refuses every path that leaves the shared checkout or reaches its git metadata', async () => {
    await plantLinksToSibling()
    const read = (relativePath: string) =>
      call(alice, 'files.read', { worktree: alpha.worktree, relativePath })
    const write = (relativePath: string) =>
      call(alice, 'files.write', {
        worktree: alpha.worktree,
        relativePath,
        content: 'x',
        expectedExecutionHostId: 'local'
      })
    for (const path of [
      '../beta/b.txt',
      join(sandbox, 'beta', 'b.txt'),
      'link.txt',
      'escape/b.txt',
      '.git/config',
      '.GIT/config',
      'src/../../beta/b.txt'
    ]) {
      expect(await read(path), path).toMatchObject(FORBIDDEN)
    }
    for (const path of [
      'escape/planted.txt',
      'link.txt',
      '.git/hooks/pre-commit',
      '../x.txt',
      // Files the host runs on its own: its hook scripts and runners.
      'orca.yaml',
      'ORCA.YAML',
      '.orca/issue-command'
    ]) {
      expect(await write(path), path).toMatchObject(FORBIDDEN)
    }
    // A backslash is a separator only on Windows; elsewhere it is never rewritten into one.
    expect(await write('src\\slash.txt')).toMatchObject(
      process.platform === 'win32' ? { ok: true } : FORBIDDEN
    )
    expect(existsSync(join(sandbox, 'alpha', 'orca.yaml'))).toBe(false)
    expect(existsSync(join(sandbox, 'alpha', 'src', 'slash.txt'))).toBe(
      process.platform === 'win32'
    )
    expect(existsSync(join(sandbox, 'beta', 'planted.txt'))).toBe(false)
    expect(readFileSync(join(sandbox, 'beta', 'b.txt'), 'utf8')).toBe('beta secret')
    expect(existsSync(join(sandbox, 'alpha', '.git', 'hooks'))).toBe(false)

    expect(await write('src/notes.txt')).toMatchObject({ ok: true })
    expect(readFileSync(join(sandbox, 'alpha', 'src', 'notes.txt'), 'utf8')).toBe('x')
  })

  it('keeps a listing’s exclusions inside the checkout and drops the rest', async () => {
    await writeFile(join(sandbox, 'alpha', 'top.txt'), 'top')
    const listed = await call(alice, 'files.listAll', {
      worktree: alpha.worktree,
      excludePaths: [join(sandbox, 'alpha', 'src'), join(sandbox, 'beta'), '../beta']
    })
    expect(listed).toEqual({ ok: true, result: ['top.txt'] })
  })

  it('never shares a project added after the grant', async () => {
    await mkdir(join(sandbox, 'gamma'))
    await writeFile(join(sandbox, 'gamma', 'g.txt'), 'gamma')
    const gamma = await addFolderProject(join(sandbox, 'gamma'))
    expect(await repoIdsListed(alice)).toEqual([alpha.id])
    expect(
      await call(alice, 'files.read', { worktree: gamma.worktree, relativePath: 'g.txt' })
    ).toMatchObject(FORBIDDEN)
  })

  it('sends only its own projects’ change notices, and ends the stream once access is withdrawn', async () => {
    const events = stream(alice, 'runtime.clientEvents.subscribe')
    await vi.waitFor(() => expect(events.frames[0]).toMatchObject({ type: 'ready', snapshot: {} }))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the runtime's own event bus, which the stream subscribes to.
    const host = runtime as unknown as { emitClientEvent: (event: RuntimeClientEvent) => void }
    host.emitClientEvent({ type: 'worktreesChanged', repoId: beta.id })
    host.emitClientEvent({ type: 'worktreesChanged', repoId: alpha.id })
    await vi.waitFor(() => expect(events.frames).toHaveLength(2))
    expect(events.frames[1]).toEqual({ type: 'worktreesChanged', repoId: alpha.id })

    expect(registry.setProjectAccess(alice.deviceId, sharedWith([]).projectAccess)).toEqual({
      kind: 'changed',
      deviceIds: [alice.deviceId]
    })
    host.emitClientEvent({ type: 'worktreesChanged', repoId: alpha.id })
    await events.done
    expect(events.frames.at(-1)).toEqual({ type: 'end' })
    expect(events.frames.some((frame) => frame.repoId === beta.id)).toBe(false)
    expect(
      await call(alice, 'files.read', { worktree: alpha.worktree, relativePath: 'src/a.txt' })
    ).toMatchObject(FORBIDDEN)
    expect(await repoIdsListed(alice)).toEqual([])
  })

  it('refuses shells, agents, browser, settings, git hooks, formatters and pairing', async () => {
    const escapes: [string, unknown][] = [
      ['terminal.create', { worktree: alpha.worktree }],
      ['session.tabs.createTerminal', { worktree: alpha.worktree }],
      ['agent.launch', { worktree: alpha.worktree, agent: 'claude' }],
      ['browser.goto', { url: 'file:///' }],
      ['settings.get', {}],
      ['settings.update', { artifactSharingEnabled: true }],
      ['accounts.list', {}],
      ['git.commit', { worktree: alpha.worktree, message: 'x' }],
      ['git.checkout', { worktree: alpha.worktree, ref: 'main' }],
      ['files.formatText', { worktree: alpha.worktree, relativePath: 'src/a.txt', text: '' }],
      ['files.copy', { worktree: alpha.worktree, sourcePath: '/etc/hosts', destinationPath: 'x' }],
      ['worktree.create', { repo: alpha.id, name: 'x' }],
      ['repo.add', { path: join(sandbox, 'beta') }],
      ['pairing.createOffer', {}],
      ['pairing.delegatedMobileDevice.sync', {}],
      ['ssh.connect', { targetId: 'x' }],
      ['connector.reply', {}],
      ['orchestration.dispatch', {}]
    ]
    for (const [method, params] of escapes) {
      expect(
        ALL_RPC_METHODS.some((entry) => entry.name === method),
        method
      ).toBe(true)
      expect(await call(alice, method, params), method).toMatchObject(FORBIDDEN)
    }
  })

  it('denies every method it was not explicitly given', () => {
    const scope = optionsOf(alice).callerScope
    const allowed = new Set<string>(PROJECT_SCOPED_METHOD_NAMES)
    for (const name of allowed) {
      expect(
        ALL_RPC_METHODS.some((entry) => entry.name === name),
        name
      ).toBe(true)
    }
    const admitted = ALL_RPC_METHODS.filter(
      (entry) => !denyRpcMethodForCaller(scope, entry.name, entry.permission, entry.share)
    )
    expect(admitted.map((entry) => entry.name).every((name) => allowed.has(name))).toBe(true)
    expect(
      admitted.some((entry) => /^(terminal|agent|browser|settings|pty|ssh)\./.test(entry.name))
    ).toBe(false)
  })
})

describe('stored project access', () => {
  it('survives a restart, and a damaged entry narrows to no projects', () => {
    const reopened = new DeviceRegistry(join(sandbox, 'registry'))
    expect(reopened.effectiveProjectAccessOf(reopened.getDevice(alice.deviceId)!)).toEqual({
      kind: 'projects',
      repoIds: [alpha.id]
    })
    const file = join(sandbox, 'registry', DEVICE_REGISTRY_FILENAME)
    const rows = z.array(Frame).parse(JSON.parse(readFileSync(file, 'utf8')))
    writeFileSync(
      file,
      JSON.stringify(
        rows.map((row) =>
          row.deviceId === alice.deviceId ? { ...row, projectAccess: 'everything' } : row
        )
      )
    )
    const damaged = new DeviceRegistry(join(sandbox, 'registry'))
    expect(damaged.effectiveProjectAccessOf(damaged.getDevice(alice.deviceId)!)).toEqual({
      kind: 'projects',
      repoIds: []
    })
  })

  it('keeps full access for a pairing made before project sharing, and never widens a child', async () => {
    const legacy = registry.addDevice('Older pairing', 'runtime')
    expect(projectScopeOfDevice(registry, legacy)).toBeUndefined()
    expect(optionsOf(legacy).callerScope).toEqual({ kind: 'runtime-paired', grants: [] })
    expect((await repoIdsListed(legacy)).toSorted()).toEqual([alpha.id, beta.id].toSorted())

    // An offer a restricted connection minted, even one asking for everything.
    const child = registry.addDevice('Minted', 'runtime', 'network', [], {
      createdByDeviceId: alice.deviceId,
      projectAccess: { kind: 'all' }
    })
    expect(registry.effectiveProjectAccessOf(child)).toEqual({
      kind: 'projects',
      repoIds: [alpha.id]
    })
    expect(await repoIdsListed(child)).toEqual([alpha.id])
  })
})

describe('what a limited pairing never reaches through another path', () => {
  it('signs in no phone relayed under it, while a full pairing’s phone still signs in', () => {
    const limitedPhone = registry.addDevice('Phone', 'mobile', 'network', [], {
      createdByDeviceId: alice.deviceId
    })
    const legacy = registry.addDevice('Older pairing', 'runtime')
    const fullPhone = registry.addDevice('Phone', 'mobile', 'network', [], {
      createdByDeviceId: legacy.deviceId
    })
    expect(registry.validateToken(limitedPhone.token)).toBeNull()
    expect(registry.validateToken(fullPhone.token)?.deviceId).toBe(fullPhone.deviceId)
  })

  it('tells nothing about a link target outside, whether or not it exists', async () => {
    await plantLinksToSibling()
    await symlink(join(sandbox, 'missing-outside'), join(sandbox, 'alpha', 'gone'))
    const ask = (method: string, params: Record<string, unknown>) =>
      call(alice, method, { worktree: alpha.worktree, ...params })
    for (const name of ['link.txt', 'gone']) {
      expect(await ask('files.stat', { relativePath: name }), name).toMatchObject(FORBIDDEN)
    }
    // A batch answers its other paths; both links get the same refusal row in place.
    expect(
      await ask('files.pathsExist', {
        relativePaths: ['link.txt', 'src/a.txt', 'gone', 'nothing-here']
      })
    ).toEqual({
      ok: true,
      result: [
        { error: 'not_shared' },
        { exists: true },
        { error: 'not_shared' },
        { exists: false }
      ]
    })
    const listed = z
      .object({ result: z.array(z.looseObject({ name: z.string(), isSymlink: z.boolean() })) })
      .parse(await ask('files.readDir', { relativePath: '' }))
    expect(
      listed.result
        .filter((entry) => entry.isSymlink)
        .toSorted((a, b) => (a.name < b.name ? -1 : 1))
    ).toEqual(
      ['escape', 'gone', 'link.txt'].map((name) => ({ name, isDirectory: false, isSymlink: true }))
    )
  })

  it('lands no write in another project when its folder becomes a link after admission', async () => {
    const write = eraseRpcMethods(ALL_RPC_METHODS).find((entry) => entry.name === 'files.write')!
    const params = {
      worktree: alpha.worktree,
      relativePath: 'src/notes.txt',
      content: 'x',
      expectedExecutionHostId: 'local'
    }
    const admitted = await admitProjectScopedCall(
      runtime,
      projectScopeOfDevice(registry, alice)!,
      { method: write, params },
      { connectionId: 'c' }
    )
    if ('refusal' in admitted || isStreamingMethod(admitted.method)) {
      throw new Error('write not admitted')
    }
    // Another local process swaps the folder for a link into the sibling project.
    await rename(join(sandbox, 'alpha', 'src'), join(sandbox, 'alpha', 'src-old'))
    await symlink(join(sandbox, 'beta'), join(sandbox, 'alpha', 'src'))
    await expect(admitted.method.handler(admitted.params, { runtime })).rejects.toThrow()
    expect(existsSync(join(sandbox, 'beta', 'notes.txt'))).toBe(false)
  })

  it('lists no checkout of a same-id project registered on an SSH host', async () => {
    store.addRepo({ ...store.getRepo(alpha.id)!, connectionId: 'ssh-1' })
    const local = { id: `${alpha.id}::${alpha.path}`, repoId: alpha.id, hostId: 'local' }
    const remote = { id: `${alpha.id}::/remote/alpha`, repoId: alpha.id, hostId: 'ssh:ssh-1' }
    const list = eraseRpcMethods(ALL_RPC_METHODS).find((entry) => entry.name === 'worktree.list')!
    const scanned: typeof list = { ...list, handler: async () => ({ worktrees: [remote, local] }) }
    const admitted = await admitProjectScopedCall(
      runtime,
      projectScopeOfDevice(registry, alice)!,
      { method: scanned, params: {} },
      { connectionId: 'c' }
    )
    if ('refusal' in admitted || isStreamingMethod(admitted.method)) {
      throw new Error('list not admitted')
    }
    expect(await admitted.method.handler(admitted.params, { runtime })).toEqual({
      worktrees: [local]
    })
  })

  it('relays no call to another host, though a full pairing’s same call is relayed', async () => {
    const relay = (device: DeviceEntry) =>
      admitRuntimeClientRelay({
        request: { method: 'files.read', executionHost: 'runtime:own-wsl', params: {} },
        device,
        callerScope: optionsOf(device).callerScope,
        encrypted: true,
        isOwnWslHost: async () => true,
        methodPolicy: async () => ({ permission: 'workspace' })
      })
    const legacy = registry.addDevice('Older pairing', 'runtime')
    expect(await relay(legacy)).toEqual({ kind: 'relay', environmentId: 'own-wsl' })
    expect(await relay(alice)).toEqual({
      kind: 'refused',
      code: 'forbidden',
      message: PROJECT_SCOPE_DENIAL
    })
  })
})
