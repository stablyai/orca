import '../../shared/remote-runtime/host-store/environment-store-worker-test-fixture'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import {
  addEnvironmentFromPairingCode,
  removeEnvironment,
  resolveEnvironment
} from '../../shared/remote-runtime/host-store/runtime-environment-store'
import { encodePairingOffer } from '../../shared/remote-runtime/pairing/pairing'
import { removeTempDirs } from '../../shared/testing/remove-temp-dirs.test-support'
import { resolveRemoteConnection } from '../runtime/pairing/runtime-remote-pairing'
import { resolveEnvironmentSelectorForStore } from './execution-host-flag'
import { runCliMain } from '../cli-main'

it('routes an explicit paired environment ID exactly, even when another server has that name', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'orca-environment-selector-'))
  vi.stubEnv('ORCA_USER_DATA_PATH', profile)
  vi.stubEnv('ORCA_ENVIRONMENT', '')
  const addEnvironment = (name: string, port: number) =>
    addEnvironmentFromPairingCode(profile, {
      name,
      pairingCode: encodePairingOffer({
        v: 2,
        endpoint: `ws://127.0.0.1:${port}`,
        publicKeyB64: Buffer.alloc(32, port % 256).toString('base64'),
        deviceToken: 'test-token',
        pairedDeviceId: 'test-device'
      })
    })
  try {
    const target = await addEnvironment('Recipe VM', 41000)
    await addEnvironment(target.id, 41001)
    const selector = `id:${target.id}`
    await expect(resolveEnvironment(profile, selector)).resolves.toMatchObject({
      name: 'Recipe VM'
    })
    await expect(resolveEnvironmentSelectorForStore(selector, async () => [])).resolves.toEqual({
      id: target.id,
      selector
    })
    await expect(resolveRemoteConnection(profile, null, selector)).resolves.toMatchObject({
      endpoint: 'ws://127.0.0.1:41000'
    })

    const errorOutput = vi.spyOn(console, 'error').mockImplementation(() => {})
    await runCliMain(
      [
        'worktree',
        'create',
        '--project',
        'probe',
        '--name',
        'probe',
        '--no-parent',
        '--on',
        `runtime:${target.id}`,
        '--environment',
        'local'
      ],
      profile
    )
    expect(errorOutput.mock.calls.flat().join('\n')).toContain('name different Orca servers')

    errorOutput.mockClear()
    await runCliMain(
      [
        'worktree',
        'create',
        '--project',
        'probe',
        '--name',
        'probe',
        '--no-parent',
        '--on',
        'Recipe VM'
      ],
      profile
    )
    expect(errorOutput.mock.calls.flat().join('\n')).toContain('rule out one with the same name')

    await removeEnvironment(profile, target.id)
    await expect(resolveRemoteConnection(profile, null, selector)).rejects.toMatchObject({
      code: 'invalid_argument'
    })
    await expect(
      resolveEnvironmentSelectorForStore(selector, async () => [])
    ).rejects.toMatchObject({ code: 'invalid_argument' })

    const output = vi.spyOn(console, 'log').mockImplementation(() => {})
    for (const command of [
      ['worktree', 'create', '--project', 'probe', '--name', 'probe', '--no-parent', '--on'],
      ['project', 'setups', '--host']
    ]) {
      await runCliMain(
        [...command, `runtime:${target.id}`, '--environment', 'local', '--json'],
        profile
      )
      expect(JSON.parse(String(output.mock.calls.at(-1)?.[0]))).toMatchObject({
        ok: false,
        error: {
          code: 'invalid_argument',
          data: { knownEnvironments: [{ name: target.id }] }
        }
      })
      output.mockClear()
    }
  } finally {
    process.exitCode = undefined
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    await removeTempDirs([profile])
  }
})
