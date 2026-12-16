import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import * as dbus from '../../linux-secret-service/dbus-session-connection'
import { runCodexAppServerProbe } from '../../rate-limits/providers/codex/codex-app-server-spawn'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import {
  createCodexAuthJson,
  createManagedAuth,
  setupRuntimeHomeTest,
  teardownRuntimeHomeTest,
  testState
} from '../runtime-home/runtime-home-service-test-harness'
import { codexStoreSetting } from './codex-home-auth'
import { codexKeyringEntry, NoSecretService } from './codex-linux-keyring'

vi.mock(import('../../codex-cli/command'), async (original) => ({
  ...(await original()),
  resolveCodexCommandAsync: async () => '/usr/bin/echo'
}))

function session(state: 'uninitialized' | 'locked' | 'missing' | 'present') {
  const bus = {
    async resolveOwner() {
      if (state === 'missing') {
        throw new dbus.DbusError('org.freedesktop.DBus.Error.ServiceUnknown', 'Service missing')
      }
      return ':1.1'
    },
    async call({ member, path }: dbus.DbusCall) {
      if (path === '/') {
        throw new Error('No collection')
      }
      switch (member) {
        case 'SearchItems':
          return [state === 'present' ? ['/item'] : [], []]
        case 'ReadAlias':
          return [state === 'uninitialized' ? '/' : '/collection']
        case 'Get':
          return [state === 'locked']
        case 'OpenSession':
          return ['', '/session']
        case 'GetSecret':
          return [
            [
              '/session',
              Buffer.alloc(0),
              Buffer.from(createCodexAuthJson('user@example.test', 'secure', 'fixture')),
              'text/plain'
            ]
          ]
        default:
          throw new Error('Unexpected operation')
      }
    },
    close() {}
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: This transport only serves the Secret Service requests above.
  vi.spyOn(dbus, 'openSessionBus').mockResolvedValue(bus as unknown as dbus.DbusSessionConnection)
}

describe.runIf(process.platform === 'linux')('Codex Secret Service', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('allows idempotent reads and removal before the first collection exists', async () => {
    session('uninitialized')
    for (const operation of ['read', 'check', 'delete'] as const) {
      expect(await codexKeyringEntry('/fixture', operation)).toBeNull()
    }
    await expect(codexKeyringEntry('/fixture', { write: '{}' })).rejects.toThrow(
      /default.*keyring/i
    )
  })

  it('distinguishes a locked default collection from an absent service', async () => {
    session('locked')
    await expect(codexKeyringEntry('/fixture', 'read')).rejects.toThrow(/unlock/i)
    session('missing')
    await expect(codexKeyringEntry('/fixture', 'read')).rejects.toBeInstanceOf(NoSecretService)
  })

  describe('managed quota child', () => {
    installRealWorkerThreadChildProcesses()
    beforeEach(() => {
      setupRuntimeHomeTest()
      installFakeAppEnvironment({ getPath: () => testState.userDataDir })
    })
    afterEach(teardownRuntimeHomeTest)

    it('passes the effective legacy auto store to the app-server process', async () => {
      const home = createManagedAuth(
        testState.userDataDir,
        'test',
        createCodexAuthJson('file@example.test', 'file', 'fixture')
      )
      for (const [state, store] of [
        ['present', 'keyring'],
        ['missing', 'file']
      ] as const) {
        session(state)
        writeFileSync(join(home, 'config.toml'), 'cli_auth_credentials_store = "auto"\n')
        const args = await runCodexAppServerProbe(
          { codexHomePath: home, managedAccountId: 'test', rpcTimeoutMs: 1000 },
          ({ child }) =>
            new Promise<string>((resolve, reject) => {
              let output = ''
              child.stdout.on('data', (chunk) => {
                output += chunk.toString('utf8')
              })
              child.on('error', reject)
              child.once('close', () => resolve(output))
            })
        )
        expect(args).toContain(`-c cli_auth_credentials_store=${store} `)
        expect(await codexStoreSetting(home)).toBe(store)
      }
    })
  })
})
