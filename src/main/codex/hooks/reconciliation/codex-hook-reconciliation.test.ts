import { lstat, mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import type * as FsPromises from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getSystemCodexHomePath } from '../../configuration/homes/codex-home-paths'
import { markCodexProjectTrusted } from '../../../agent-launch/trust/agent-trust-presets'
import { getCodexManagedHookInstallMaterial } from '../definitions/codex-hook-definition'
import {
  reconcileRealHomeCodexHookEntries,
  removeRealHomeCodexHookForOptOut
} from './codex-real-home-hook-install'
import { readHookTrustEntries } from '../../trust/toml/config-toml-trust'
import { computeCodexTrustKey } from '../../trust/identity/codex-trust-identity'
import {
  getCodexHookTrustMemoPath,
  memoizeCodexHookAnswer
} from '../../trust/hooks/codex-hook-trust-memo'

const unsupportedLink = vi.hoisted(() => ({ target: '' }))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  return {
    ...actual,
    link: async (...args: Parameters<typeof actual.link>) => {
      if (args[1] === unsupportedLink.target) {
        throw Object.assign(new Error('fixture filesystem lacks hard links'), { code: 'ENOTSUP' })
      }
      return actual.link(...args)
    }
  }
})

vi.mock('../../trust/project-trust/codex-project-trust-worker-spawn', async () => ({
  spawnCodexProjectTrustWorker: (
    await import('../../trust/project-trust/codex-project-trust-worker.test-fixture')
  ).codexProjectTrustTestWorker.factory
}))

let home: string
let config: string
let hooks: string

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'orca-codex-hook-reconcile-'))
  vi.stubEnv('ORCA_USER_DATA_PATH', home)
  vi.stubEnv('HOME', home)
  vi.stubEnv('USERPROFILE', home)
  expect(homedir()).toBe(home)
  expect(getSystemCodexHomePath()).toBe(join(home, '.codex'))
  await mkdir(join(home, '.codex'))
  config = join(home, '.codex', 'config.toml')
  hooks = join(home, '.codex', 'hooks.json')
})

afterEach(async () => {
  unsupportedLink.target = ''
  vi.unstubAllEnvs()
  await rm(home, { recursive: true, force: true })
})

it('approves and removes Orca’s real-home hook without losing a user hook or a concurrent project grant', async () => {
  const userHook = { hooks: [{ type: 'command', command: 'user-hook' }] }
  const original = JSON.stringify({ hooks: { Stop: [userHook] } })
  unsupportedLink.target = join(home, 'codex-real-home-hooks', 'hooks.json.pre-orca')
  await writeFile(hooks, original)
  const userKey = computeCodexTrustKey({
    sourcePath: hooks,
    eventLabel: 'stop',
    groupIndex: 0,
    handlerIndex: 0,
    command: 'user-hook'
  })
  await writeFile(
    config,
    `model = "user-model"\n\n[hooks.state.${JSON.stringify(userKey)}]\ntrusted_hash = "user-stop-approval"\nenabled = false\n`
  )

  const hashes = { stop: 'known-codex-stop-hash' }
  const project = join(home, 'project')
  await Promise.all([
    reconcileRealHomeCodexHookEntries({
      isEnabled: () => true,
      hashes,
      convertOlderForms: true
    }),
    markCodexProjectTrusted(project, [config])
  ])

  const installed = JSON.parse(await readFile(hooks, 'utf8'))
  const { command } = getCodexManagedHookInstallMaterial()
  expect(installed.hooks.Stop[0]).toEqual(userHook)
  expect(installed.hooks.Stop[1].hooks[0].command).toBe(command)
  const trustKey = computeCodexTrustKey({
    sourcePath: hooks,
    eventLabel: 'stop',
    groupIndex: 1,
    handlerIndex: 0,
    command
  })
  expect(readHookTrustEntries(config).get(trustKey)).toEqual({
    trustedHash: hashes.stop,
    enabled: true
  })
  expect(await readFile(join(home, 'codex-real-home-hooks', 'hooks.json.pre-orca'), 'utf8')).toBe(
    original
  )

  expect(await removeRealHomeCodexHookForOptOut([hashes])).toBe('removed')
  expect(JSON.parse(await readFile(hooks, 'utf8'))).toEqual(JSON.parse(original))
  expect(readHookTrustEntries(config).has(trustKey)).toBe(false)
  expect(readHookTrustEntries(config).get(userKey)).toEqual({
    trustedHash: 'user-stop-approval',
    enabled: false
  })
  const remaining = await readFile(config, 'utf8')
  expect(remaining).toContain('model = "user-model"')
  expect(remaining).toContain('trust_level = "trusted"')
})

it.skipIf(process.platform === 'win32')(
  'replaces an Orca memo symlink without writing its target',
  async () => {
    const memo = getCodexHookTrustMemoPath()
    const unrelatedFile = join(home, 'user-settings.json')
    await mkdir(dirname(memo), { recursive: true })
    await writeFile(unrelatedFile, '{"untouched":true}\n')
    await symlink(unrelatedFile, memo)

    await memoizeCodexHookAnswer('/fixture/codex', 'fingerprint', 'hook-command', {
      kind: 'hashes',
      codexVersion: '1.2.3',
      hashes: { stop: 'fixture-hash' }
    })

    expect(await readFile(unrelatedFile, 'utf8')).toBe('{"untouched":true}\n')
    expect((await lstat(memo)).isSymbolicLink()).toBe(false)
    expect(await readFile(memo, 'utf8')).toContain('fixture-hash')
  }
)
