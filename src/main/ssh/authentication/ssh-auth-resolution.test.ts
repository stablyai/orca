import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import type * as OsModule from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import { resolvePrivateKeys } from './ssh-auth-resolution'
import {
  findPostQuantumIdentityKeyType,
  requiresSystemSshForSecurityKey
} from '../system-transport/ssh-transport-selection'
import { buildSshArgs } from '../system-transport/system-ssh-args'
import {
  createOpenSshPrivateKeyFixture,
  createOpenSshPublicKeyFixture
} from './testing/ssh-security-key-identity.test-fixture'

const { homedirMock } = vi.hoisted(() => ({
  homedirMock: vi.fn(() => '/home/testuser')
}))

vi.mock('node:os', async () => {
  const actual = await vi.importActual<typeof OsModule>('node:os')
  return {
    ...actual,
    homedir: homedirMock
  }
})

const tempDirs: string[] = []

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

function makeHomeWithDefaultKeys(): string {
  const home = mkdtempSync(join(tmpdir(), 'orca-ssh-auth-'))
  tempDirs.push(home)
  homedirMock.mockReturnValue(home)
  mkdirSync(join(home, '.ssh'), { recursive: true })
  writeFileSync(join(home, '.ssh', 'id_ed25519'), 'fake-default-key', 'utf-8')
  writeFileSync(
    join(home, '.ssh', 'id_ed25519_sk'),
    createOpenSshPrivateKeyFixture(['sk-ssh-ed25519@openssh.com'])
  )
  return home
}

function makeTarget(overrides: Partial<SshTarget> = {}): SshTarget {
  return {
    id: 'ssh-1',
    label: 'box',
    configHost: 'box',
    host: 'box.example.com',
    port: 22,
    username: 'alice',
    source: 'ssh-config',
    ...overrides
  }
}

describe('IdentityFile none fallback', () => {
  it('does not offer default keys when ssh -G fails and identityFileNone is set', () => {
    makeHomeWithDefaultKeys()

    expect(resolvePrivateKeys(makeTarget(), null).map((key) => key.path)).toEqual([
      '~/.ssh/id_ed25519'
    ])
    expect(resolvePrivateKeys(makeTarget({ identityFileNone: true }), null)).toEqual([])
  })

  it('does not probe default security keys when ssh -G fails and identityFileNone is set', async () => {
    makeHomeWithDefaultKeys()

    await expect(
      requiresSystemSshForSecurityKey(makeTarget({ identityFileNone: true }), null)
    ).resolves.toBe(false)
  })

  it('passes IdentityFile=none for manual targets without an explicit key', () => {
    const args = buildSshArgs(
      makeTarget({ source: 'manual', configHost: 'box.example.com', identityFileNone: true }),
      { disableControlMaster: true }
    )
    expect(args).toContain('IdentityFile=none')
    expect(args).not.toContain('-i')
  })
})

describe('post-quantum identities', () => {
  it('leaves ssh2 only when the first present identity is post-quantum', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-ssh-pq-'))
    tempDirs.push(dir)
    const encryptedPq = join(dir, 'pq')
    const p384 = join(dir, 'p384')
    const classic = join(dir, 'classic')
    const agentHeld = join(dir, 'agent-held')
    writeFileSync(
      encryptedPq,
      createOpenSshPrivateKeyFixture(['ssh-mldsa44-ed25519'], { encrypted: true })
    )
    writeFileSync(classic, createOpenSshPrivateKeyFixture(['ssh-ed25519']))
    writeFileSync(p384, createOpenSshPrivateKeyFixture(['ssh-mldsa87-p384']))
    writeFileSync(`${agentHeld}.pub`, createOpenSshPublicKeyFixture('ssh-mldsa87-p384'))
    const unreadable = join(dir, 'unreadable')
    mkdirSync(unreadable)
    writeFileSync(`${unreadable}.pub`, createOpenSshPublicKeyFixture('ssh-mldsa87-p384'))
    const keyTypeFor = (...identityFile: string[]): Promise<string | null> =>
      findPostQuantumIdentityKeyType(makeTarget(), { identityFile })

    expect(await keyTypeFor(join(dir, 'absent'), encryptedPq, classic)).toBe('ssh-mldsa44-ed25519')
    expect(await keyTypeFor(classic, encryptedPq)).toBeNull()
    expect(await keyTypeFor(p384, encryptedPq)).toBe('ssh-mldsa87-p384')
    expect(await keyTypeFor(agentHeld)).toBe('ssh-mldsa87-p384')
    expect(await keyTypeFor(agentHeld, classic)).toBeNull()
    expect(await keyTypeFor(unreadable)).toBeNull()
    expect(await keyTypeFor(unreadable, encryptedPq)).toBe('ssh-mldsa44-ed25519')
  })
})
