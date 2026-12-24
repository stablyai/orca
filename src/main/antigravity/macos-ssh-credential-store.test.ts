import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { afterEach, expect, it, vi } from 'vitest'
import { runProcess } from '@orca/process-host'
import { agyCredentialPresence } from './agy-credential-presence'
import { agyLoginStores, readAgyLoginStoreSnapshot } from './agy-login-store-snapshot'
import { credential } from './native-account-test-fixtures'
import { encodeAntigravityKeychainValue } from './native-credential-codec'
import { createAntigravityHostCredentialBackend } from './native-host-credential-backend'

vi.mock('@orca/process-host', () => ({ runProcess: vi.fn() }))

const homes: string[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })))
})

const unified = (subject: string) =>
  JSON.stringify({ ...JSON.parse(credential(subject)), unified: true })

it.skipIf(process.platform === 'win32')(
  'follows the keychain lock under inherited SSH_* in every reader of the macOS agy login',
  async () => {
    const home = await mkdtemp(join(tmpdir(), 'agy-ssh-keychain-'))
    homes.push(home)
    const appData = join(home, '.gemini', 'antigravity-cli')
    await mkdir(appData, { recursive: true })
    await writeFile(join(appData, 'antigravity-oauth-token-unified'), unified('file'), {
      mode: 0o600
    })
    await writeFile(join(appData, 'antigravity-oauth-token-unified-session'), '')

    vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
    vi.stubEnv('AGY_CLI_FORCE_FILE_TOKEN_STORAGE', '')
    vi.stubEnv('WSL_DISTRO_NAME', '')
    vi.stubEnv('WSL_INTEROP', '')
    vi.stubEnv('AGY_UNIFIED_LOGIN', '')
    vi.stubEnv('SSH_CONNECTION', '192.0.2.10 54321 192.0.2.20 22')
    let now = 0
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    let lock: 'locked' | 'unlocked' | 'timeout' = 'locked'
    let lockProbes = 0
    vi.mocked(runProcess).mockImplementation(async ({ program, args }) => {
      const result = { signal: null, stderr: '', timedOut: false, code: 0 }
      if (program === '/usr/bin/osascript') {
        lockProbes += args?.includes('--') ? 0 : 1
        return { ...result, stdout: `${lock}\n`, timedOut: lock === 'timeout' }
      }
      if (!args?.includes('antigravity')) {
        return { ...result, code: 44, stdout: '' }
      }
      return {
        ...result,
        stdout: args.includes('-w')
          ? encodeAntigravityKeychainValue(credential('keychain'))
          : 'keychain: "/Users/someone/Library/Keychains/login.keychain-db"\n    "cdat"<timedate>=0x32  "20260101000000Z\\000"\n'
      }
    })

    const backend = createAntigravityHostCredentialBackend(home)
    const observe = async () => {
      const slots: [string, boolean][] = []
      const presence = await agyCredentialPresence(home, {
        onSlot: (slot, bypassed) => slots.push([slot, bypassed])
      })
      const stores = await Promise.all(
        agyLoginStores(home).map(async (store) => [
          store.keychain,
          (await readAgyLoginStoreSnapshot(store)).grantId !== null
        ])
      )
      return { presence, slots, stores, subject: (await backend.read())?.contents }
    }

    const onFiles = {
      presence: 'present',
      slots: [['unified', true]],
      stores: [
        [false, true],
        [true, false]
      ],
      subject: unified('file')
    }
    const onKeychain = {
      presence: 'present',
      slots: [['legacy', false]],
      stores: [
        [false, false],
        [true, true]
      ],
      subject: credential('keychain')
    }

    expect(await observe()).toEqual(onFiles)
    expect(lockProbes).toBe(1)

    lock = 'unlocked'
    now += 5_000
    expect(await observe()).toEqual(onKeychain)

    lock = 'timeout'
    now += 5_000
    expect(
      await agyCredentialPresence(home, { onSlot: (_, bypassed) => expect(bypassed).toBe(false) })
    ).not.toBe('absent')
    expect(lockProbes).toBe(3)

    lock = 'locked'
    now += 5_000
    expect(await observe()).toEqual(onFiles)
  }
)
