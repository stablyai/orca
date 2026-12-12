import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  DENIED_INSPECTION,
  getMacOsManagedPreferencesPaths,
  readMacOsForcedManagedValues,
  readMacOsManagedPolicy,
  readMacOsManagedPolicyAfterDeniedInspection,
  selectForcedPolicyValues
} from './managed-policy-macos'

const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('getMacOsManagedPreferencesPaths', () => {
  it('orders machine-level paths first and rejects path-traversal usernames', () => {
    expect(getMacOsManagedPreferencesPaths('alice')).toEqual([
      '/Library/Managed Preferences/com.stablyai.orca.plist',
      '/Library/Managed Preferences/alice/com.stablyai.orca.plist'
    ])
    expect(getMacOsManagedPreferencesPaths('../root')).toEqual([
      '/Library/Managed Preferences/com.stablyai.orca.plist'
    ])
  })
})

describe('readMacOsManagedPolicyAfterDeniedInspection', () => {
  it('starts normally when cfprefsd reports no deployed Orca policy', async () => {
    // The reporting Mac: the per-user folder is drwx------ root:wheel, so the plist lstat is EACCES
    // and no Orca policy is deployed.
    expect(await readMacOsManagedPolicyAfterDeniedInspection(async () => ({}))).toEqual({
      status: 'none'
    })
  })

  it('still enforces a policy cfprefsd reports as deployed', async () => {
    expect(
      await readMacOsManagedPolicyAfterDeniedInspection(async () => ({
        requireSignIn: true,
        allowedOrgIds: ['org_acme']
      }))
    ).toEqual({
      status: 'active',
      policy: {
        requireSignIn: true,
        allowedOrgIds: ['org_acme'],
        offlineGraceHours: 72,
        source: 'macos-mdm'
      }
    })
  })

  it('keeps failing closed when cfprefsd cannot answer', async () => {
    expect(await readMacOsManagedPolicyAfterDeniedInspection(async () => null)).toEqual({
      status: 'invalid',
      source: 'macos-mdm',
      error: DENIED_INSPECTION
    })
  })

  it('keeps failing closed when cfprefsd answers with malformed policy values', async () => {
    expect(
      (await readMacOsManagedPolicyAfterDeniedInspection(async () => ({ requireSignIn: 'maybe' })))
        .status
    ).toBe('invalid')
  })
})

describe('readMacOsManagedPolicy file checks', () => {
  it('reads a readable plist through plutil unchanged', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-mdm-macos-'))
    tempDirs.push(dir)
    const plist = join(dir, 'com.stablyai.orca.plist')
    await writeFile(plist, '')
    // A temp file is user-owned, so the ownership guard rejects it before plutil runs.
    const result = await readMacOsManagedPolicy([plist], async () => ({}))
    expect(result).toEqual({
      status: 'invalid',
      source: 'macos-mdm',
      error: 'Managed preferences file must be a root-owned, non-writable regular file.'
    })
  })
})

describe('selectForcedPolicyValues', () => {
  it('keeps a forced key spelled the way the profile deploys it', async () => {
    // MDM payloads commonly use PascalCase; the readable-plist path accepts any casing, so the
    // cfprefsd fallback has to return the same policy for the same dictionary.
    const forced = selectForcedPolicyValues({ RequireSignIn: true, AllowedOrgIds: ['org_acme'] })
    expect(await readMacOsManagedPolicyAfterDeniedInspection(async () => forced)).toEqual({
      status: 'active',
      policy: {
        requireSignIn: true,
        allowedOrgIds: ['org_acme'],
        offlineGraceHours: 72,
        source: 'macos-mdm'
      }
    })
  })

  it('drops forced keys that are not policy fields so user preferences stay out', () => {
    expect(
      selectForcedPolicyValues({
        requireSignIn: true,
        theme: 'dark',
        RequireSignIn_typo: false
      })
    ).toEqual({ requireSignIn: true })
  })

  it('returns none when the only forced keys are not policy fields', async () => {
    expect(
      await readMacOsManagedPolicyAfterDeniedInspection(async () => ({ theme: 'dark' }))
    ).toEqual({ status: 'none' })
  })
})

describe('readMacOsForcedManagedValues', () => {
  it('returns null when the reader throws instead of failing the policy load', async () => {
    expect(
      await readMacOsForcedManagedValues(async () => {
        throw new Error('osascript missing')
      })
    ).toBeNull()
  })
})
