import { expect, it, vi } from 'vitest'
import { redirectSystemPath } from '../../app/+native-intent'

// Fingerprints are the first 16 base64url characters of SHA-256 of each 32-byte key.
vi.mock('../host-catalog/host-store', () => ({
  loadHostCatalog: async () => [
    { id: 'host-1', publicKeyB64: 'AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=' },
    { id: 'host-2', publicKeyB64: 'AgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgI=' }
  ]
}))

it('opens the paired computer a fingerprint names, keeping the rest of the link', async () => {
  await expect(
    redirectSystemPath({
      path: 'orca://h/fp:dYd7tB05O1-4RVzm/session/wt%2F1?paneKey=tab%3A1'
    })
  ).resolves.toBe('/h/host-2/session/wt%2F1?paneKey=tab%3A1')
  await expect(redirectSystemPath({ path: 'orca://h/fp:cs1uhCLEB_ttCYaQ' })).resolves.toBe(
    '/h/host-1'
  )
})

it('goes Home for a fingerprint no paired computer has', async () => {
  for (const path of [
    'orca://h/fp:AAAAAAAAAAAAAAAA/session/wt',
    'orca://h/fp:dYd7tB05O1-4RVz/session/wt',
    'orca://h/fp:/session/wt'
  ]) {
    await expect(redirectSystemPath({ path })).resolves.toBe('/')
  }
})
