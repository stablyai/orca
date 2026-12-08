import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import fixture from './fixtures/v2-managed-secret.json'
import { readZcodeV2PlanCredential, type ZcodeCredentialHost } from './zcode-v2-plan-credentials'

let root: string
let directory: string
let host: ZcodeCredentialHost

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-zcode-managed-'))
  directory = join(root, '.zcode', 'v2')
  mkdirSync(directory, { recursive: true })
  copyFileSync(
    join(import.meta.dirname, 'fixtures/v2-upstream/zai/provider_config.json'),
    join(directory, 'provider_config.json')
  )
  writeFileSync(join(directory, 'credentials.json'), JSON.stringify(fixture.credentials))
  host = {
    home: root,
    platform: process.platform,
    username: 'synthetic-user',
    env: { ZCODE_CREDENTIAL_SECRET: fixture.provenance.secret }
  }
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

it('reads upstream enc:v2:env credentials from each managed secret source without trimming it', async () => {
  const expected = {
    status: 'ok',
    apiKey: 'synthetic-managed-api-key',
    identity: '["account:zai-individual-coding-plan","synthetic managed account/@with spaces"]'
  }
  expect(await readZcodeV2PlanCredential(host)).toMatchObject(expected)

  const explicit = join(root, 'explicit-secret')
  writeFileSync(explicit, fixture.provenance.secret)
  host.env = { ZCODE_CREDENTIAL_SECRET_FILE: explicit }
  expect(await readZcodeV2PlanCredential(host)).toMatchObject(expected)

  writeFileSync(join(directory, 'credential-secret'), fixture.provenance.secret, { mode: 0o600 })
  host.env = {}
  expect(await readZcodeV2PlanCredential(host)).toMatchObject(expected)
})

it.each(['selection', 'store'] as const)(
  'refuses a credential snapshot when the %s changes during secret-file decryption',
  async (changed) => {
    const explicit = join(root, 'explicit-secret')
    writeFileSync(explicit, fixture.provenance.secret)
    host.env = { ZCODE_CREDENTIAL_SECRET_FILE: explicit }
    const provider =
      changed === 'selection'
        ? 'account:bigmodel-individual-coding-plan'
        : 'account:zai-individual-coding-plan'
    const nextIdentity =
      changed === 'selection'
        ? 'synthetic-current-account'
        : 'synthetic managed account/@with spaces'
    const nextStore = {
      ...fixture.credentials,
      ...(changed === 'selection'
        ? { [`account-provider:${provider}:identity`]: nextIdentity }
        : {}),
      [`account-provider:coding-plan:${provider}:account:${encodeURIComponent(nextIdentity)}:api-key`]:
        'synthetic-current-key'
    }
    if (changed === 'selection') {
      writeFileSync(join(directory, 'credentials.json'), JSON.stringify(nextStore))
    }

    const pending = readZcodeV2PlanCredential(host)
    if (changed === 'selection') {
      copyFileSync(
        join(import.meta.dirname, 'fixtures/v2-upstream/bigmodel/provider_config.json'),
        join(directory, 'provider_config.json')
      )
    } else {
      writeFileSync(join(directory, 'credentials.json'), JSON.stringify(nextStore))
    }
    expect(await pending).toEqual({ status: 'unavailable' })
    expect(await readZcodeV2PlanCredential(host)).toMatchObject({
      status: 'ok',
      apiKey: 'synthetic-current-key'
    })
  }
)

it('refuses wrong keys, unauthenticated values and incompatible secret sources', async () => {
  host.env = { ZCODE_CREDENTIAL_SECRET: 'different-managed-secret' }
  expect(await readZcodeV2PlanCredential(host)).toEqual({ status: 'error' })
  host.env = {
    ZCODE_CREDENTIAL_SECRET: fixture.provenance.secret,
    ZCODE_CREDENTIAL_SECRET_FILE: join(root, 'conflicting-secret')
  }
  expect(await readZcodeV2PlanCredential(host)).toEqual({ status: 'error' })

  const secretPath = join(directory, 'credential-secret')
  writeFileSync(secretPath, fixture.provenance.secret, { mode: 0o600 })
  host.env = {}
  if (process.platform !== 'win32') {
    chmodSync(secretPath, 0o644)
    expect(await readZcodeV2PlanCredential(host)).toEqual({ status: 'error' })
    chmodSync(secretPath, 0o600)
  }
  writeFileSync(secretPath, 'too-short')
  expect(await readZcodeV2PlanCredential(host)).toEqual({ status: 'error' })
  writeFileSync(secretPath, fixture.provenance.secret)
  writeFileSync(join(directory, 'credential-source'), 'os\n')
  expect(await readZcodeV2PlanCredential(host)).toEqual({ status: 'error' })

  host.env = { ZCODE_CREDENTIAL_SECRET: fixture.provenance.secret }
  expect((await readZcodeV2PlanCredential(host)).status).toBe('ok')
  const identityKey = 'account-provider:account:zai-individual-coding-plan:identity'
  const original = fixture.credentials[identityKey]
  const tagStart = original.indexOf('.') + 1
  const tampered =
    original.slice(0, tagStart) +
    (original[tagStart] === 'A' ? 'B' : 'A') +
    original.slice(tagStart + 1)
  writeFileSync(
    join(directory, 'credentials.json'),
    JSON.stringify({ ...fixture.credentials, [identityKey]: tampered })
  )
  expect(await readZcodeV2PlanCredential(host)).toEqual({ status: 'error' })
  writeFileSync(
    join(directory, 'credentials.json'),
    JSON.stringify({ ...fixture.credentials, [identityKey]: original.replace(':env:', ':os:') })
  )
  expect(await readZcodeV2PlanCredential(host)).toEqual({ status: 'error' })
})
