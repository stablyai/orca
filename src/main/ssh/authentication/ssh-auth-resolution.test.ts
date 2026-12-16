import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import type * as OsModule from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import {
  resolveAgentSocket,
  resolveAgentConfigValue,
  resolveIdentityFilePaths,
  resolvePrivateKeys
} from './ssh-auth-resolution'
import { parseSshConfig, sshConfigHostsToTargets } from '../config/ssh-config-parser'
import { resolveEffectiveProxy } from '../system-transport/ssh-proxy-command'
import {
  requiresSystemSshForSecurityKey,
  shouldUseSystemSshTransport
} from '../system-transport/ssh-transport-selection'
import { buildSshArgs } from '../system-transport/system-ssh-args'
import { createOpenSshPrivateKeyFixture } from './testing/ssh-security-key-identity.test-fixture'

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

it('does not reuse a wildcard key, agent or proxy when live config lookup fails', () => {
  const config = parseSshConfig(
    [
      'Host *',
      '  IdentityFile /keys/shared',
      '  IdentityAgent /agents/shared',
      '  ProxyCommand proxy %h',
      'Host shared',
      'Host named',
      '  IdentityFile /keys/named',
      '  IdentityAgent none',
      '  ProxyJump gateway'
    ].join('\n')
  )
  const [shared, named] = sshConfigHostsToTargets(config, new Set()).map((target): SshTarget => ({
    ...target,
    source: 'ssh-config'
  }))
  expect(resolveIdentityFilePaths(named, null)).toEqual(['/keys/named'])
  expect(resolveIdentityFilePaths(shared, null)).toEqual([])
  vi.stubEnv('SSH_AUTH_SOCK', '/agents/default')
  try {
    expect(resolveAgentSocket(shared, null)).toBe('/agents/default')
    expect(resolveAgentSocket(named, null)).toBeUndefined()
  } finally {
    vi.unstubAllEnvs()
  }
  expect(resolveEffectiveProxy(shared, null)).toBeUndefined()
  expect(shouldUseSystemSshTransport(named, null)).toBe(true)
})

it('preserves literal key restrictions under shared settings when ssh -G fails', () => {
  makeHomeWithDefaultKeys()
  const config = parseSshConfig(
    [
      'Host *',
      '  IdentityFile /keys/shared',
      '  IdentitiesOnly no',
      'Host isolated',
      '  IdentityFile none',
      '  IdentitiesOnly yes'
    ].join('\n')
  )
  const [entry] = sshConfigHostsToTargets(config, new Set())
  const target = makeTarget(entry)
  expect(resolvePrivateKeys(target, null)).toEqual([])
  expect(resolveAgentConfigValue('/agents/default', target, null)).toBeUndefined()
})
