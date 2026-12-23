import { describe, expect, it } from 'vitest'
import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import { parseSshGOutput } from '../config/ssh-g-config-resolution'
import { findSshRouteDuplicates, type SshRouteResolvers } from './ssh-target-route-resolution'

const GATEWAY = '10.0.0.5'
// What upcoming OpenSSH `ssh -G` prints when no IdentityFile is configured.
const DEFAULT_IDENTITIES = [
  '~/.ssh/id_rsa',
  '~/.ssh/id_ecdsa',
  '~/.ssh/id_ecdsa384_sk',
  '~/.ssh/id_ecdsa_sk',
  '~/.ssh/id_ed25519',
  '~/.ssh/id_ed25519_sk',
  '~/.ssh/id_mldsa44_ed25519',
  '~/.ssh/id_mldsa87_p384'
]

const alias = (name: string, identityFile: string): SshTarget => ({
  id: name,
  label: name,
  configHost: name,
  host: GATEWAY,
  port: 22,
  username: 'deploy',
  identityFile,
  identitiesOnly: true,
  source: 'ssh-config'
})

const manualTarget = (extra: Partial<SshTarget> = {}): SshTarget => ({
  id: GATEWAY,
  label: GATEWAY,
  configHost: GATEWAY,
  host: GATEWAY,
  port: 22,
  username: 'deploy',
  source: 'manual',
  ...extra
})

const sshG = (identityFiles: string[], identitiesOnly: boolean): string =>
  [
    `hostname ${GATEWAY}`,
    'user deploy',
    'port 22',
    ...identityFiles.map((file) => `identityfile ${file}`),
    `identitiesonly ${identitiesOnly ? 'yes' : 'no'}`
  ].join('\n')

// ssh -G output per alias, for both the ssh2 lookup and system ssh.
const resolversFor = (outputs: Record<string, string>): SshRouteResolvers => ({
  config: async (name) => parseSshGOutput(outputs[name]!),
  systemRoute: async (target) => parseSshGOutput(outputs[target.configHost || target.host]!),
  aliasClaimed: () => true
})

describe('findSshRouteDuplicates', () => {
  it('keeps aliases on one gateway that pin different identities', async () => {
    const duplicates = await findSshRouteDuplicates(
      [{ alias: 'beta', candidate: alias('beta', '/keys/b') }],
      [alias('alpha', '/keys/a')],
      resolversFor({ alpha: sshG(['/keys/a'], true), beta: sshG(['/keys/b'], true) })
    )
    expect(duplicates.size).toBe(0)
  })

  it('dedupes aliases pinning one key spelled two ways', async () => {
    const duplicates = await findSshRouteDuplicates(
      [{ alias: 'beta', candidate: alias('beta', '/keys/./team') }],
      [alias('alpha', '/keys/team')],
      resolversFor({ alpha: sshG(['/keys/team'], true), beta: sshG(['/keys/./team'], true) })
    )
    expect(duplicates.get('beta')).toBe('alpha')
  })

  it.each([
    ['alpha', 'beta'],
    ['beta', 'alpha']
  ])('keeps %s next to %s when one pins a default-named key', async (existing, inserted) => {
    const keys: Record<string, string> = { alpha: '~/.ssh/id_ed25519', beta: '~/.ssh/work_key' }
    const duplicates = await findSshRouteDuplicates(
      [{ alias: inserted, candidate: alias(inserted, keys[inserted]!) }],
      [alias(existing, keys[existing]!)],
      resolversFor({ alpha: sshG([keys.alpha!], true), beta: sshG([keys.beta!], true) })
    )
    expect(duplicates.size).toBe(0)
  })

  it('dedupes a pinned alias against a manual target without IdentitiesOnly', async () => {
    const duplicates = await findSshRouteDuplicates(
      [{ alias: 'beta', candidate: alias('beta', '/keys/b') }],
      [manualTarget({ identityFile: '/keys/a' })],
      resolversFor({ [GATEWAY]: sshG(DEFAULT_IDENTITIES, false), beta: sshG(['/keys/b'], true) })
    )
    expect(duplicates.get('beta')).toBe(GATEWAY)
  })

  it('dedupes a pinned alias against a manual target pinning the same key', async () => {
    const duplicates = await findSshRouteDuplicates(
      [{ alias: 'beta', candidate: alias('beta', '/keys/a') }],
      [manualTarget({ identityFile: '/keys/a', identitiesOnly: true })],
      resolversFor({ [GATEWAY]: sshG(DEFAULT_IDENTITIES, false), beta: sshG(['/keys/a'], true) })
    )
    expect(duplicates.get('beta')).toBe(GATEWAY)
  })

  it('dedupes a pinned alias against a keyless manual target under a global IdentitiesOnly', async () => {
    const duplicates = await findSshRouteDuplicates(
      [{ alias: 'beta', candidate: alias('beta', '/keys/b') }],
      [manualTarget()],
      resolversFor({ [GATEWAY]: sshG(DEFAULT_IDENTITIES, true), beta: sshG(['/keys/b'], true) })
    )
    expect(duplicates.get('beta')).toBe(GATEWAY)
  })
})

it('uses the first compatible saved label per route without matching other inserts', async () => {
  const targets = [
    alias('first', '/dummy/a'),
    alias('same', '/dummy/b'),
    alias('repeat', '/dummy/b'),
    { ...alias('fallback', '/dummy/c'), identitiesOnly: false },
    alias('late', '/dummy/d'),
    { ...alias('another', '/dummy/e'), identitiesOnly: false }
  ]
  const incoming = [
    alias('exact', '/dummy/b'),
    alias('after', '/dummy/d'),
    alias('missing', '/dummy/x'),
    { ...alias('any', '/dummy/x'), identitiesOnly: false },
    ...['other', 'also-other'].map((name) => ({
      ...alias(name, '/dummy/b'),
      host: 'other.invalid'
    }))
  ]
  const outputs = Object.fromEntries(
    [...targets, ...incoming].map((target) => [
      target.label,
      sshG([target.identityFile!], Boolean(target.identitiesOnly)).replace(GATEWAY, target.host)
    ])
  )
  const duplicates = await findSshRouteDuplicates(
    incoming.map((candidate) => ({ alias: candidate.label, candidate })),
    targets,
    resolversFor(outputs)
  )
  expect([...duplicates]).toEqual([
    ['exact', 'same'],
    ['after', 'fallback'],
    ['missing', 'fallback'],
    ['any', 'first']
  ])
})
