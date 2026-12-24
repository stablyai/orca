import { afterEach, expect, it } from 'vitest'
import {
  resetWindowsSecurityLoadForTests,
  setWindowsSecurityForTests
} from '../../shared/secure-storage/windows-security-addon'
import { createFakeWindowsSecurity } from '../../shared/secure-storage/windows-security-addon.test-fixture'
import { createLatestBlobDpapiUnprotect } from './current-user-unprotect'

afterEach(() => {
  resetWindowsSecurityLoadForTests()
})

it('retries the same DPAPI blob after a null refusal and still caches a later success', async () => {
  const fake = createFakeWindowsSecurity()
  let calls = 0
  fake.dpapiUnprotectData = () => {
    calls += 1
    return calls === 1 ? null : Buffer.from('cursor-cli-secret')
  }
  setWindowsSecurityForTests(fake)
  const unprotect = createLatestBlobDpapiUnprotect()
  const blob = 'AQIDBAUGBwgJCgsMDQ4PEA=='

  expect(await Promise.all([unprotect(blob), unprotect(blob)])).toEqual([null, null])
  expect(calls).toBe(1)
  expect(await unprotect(blob)).toEqual(Buffer.from('cursor-cli-secret'))
  expect(await unprotect(blob)).toEqual(Buffer.from('cursor-cli-secret'))
  expect(calls).toBe(2)
})
