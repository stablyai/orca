import { describe, expect, it, vi } from 'vitest'
import { credential, harness, refreshedWithoutIdToken } from './native-account-test-fixtures'

describe('Antigravity local email matching', () => {
  it('never falls back to unverified id_token_email when a subject-bearing login or saved account has no verified email', async () => {
    const unverifiedJwt = (sub: string, email: string) =>
      JSON.stringify({
        auth_method: 'consumer',
        id_token: `e30.${Buffer.from(
          JSON.stringify({
            iss: 'https://accounts.google.com',
            sub,
            email,
            email_verified: false
          })
        ).toString('base64url')}.synthetic`,
        id_token_email: email,
        token: {
          access_token: `synthetic-${sub}`,
          refresh_token: `refresh-${sub}`,
          expiry: '2030-01-01T00:00:01Z'
        }
      })

    // 1. Saved row has subject !== null and email: null; refreshed login with matching id_token_email must not match it.
    const h1 = harness(unverifiedJwt('sub-a', 'victim@example.invalid'))
    const savedA = (await h1.service.addCurrentAccount()).activeAccountId!
    expect(h1.getVault().accounts[0]).toMatchObject({ id: savedA, subject: 'sub-a', email: null })
    h1.setNative(refreshedWithoutIdToken(2, 'refresh-other', 'victim@example.invalid'))
    expect((await h1.service.listAccounts()).activeAccountId).toBeNull()

    // 2. Saved row has subject: null and email from id_token_email; login with unverified JWT email must not claim it.
    const h2 = harness(refreshedWithoutIdToken(1, 'refresh-v', 'victim@example.invalid'))
    const savedV = (await h2.service.addCurrentAccount()).activeAccountId!
    expect(h2.getVault().accounts[0]).toMatchObject({
      id: savedV,
      subject: null,
      email: 'victim@example.invalid'
    })
    h2.setNative(unverifiedJwt('sub-other', 'victim@example.invalid'))
    expect((await h2.service.listAccounts()).activeAccountId).toBeNull()
    expect(h2.getVault().accounts[0]).toMatchObject({ id: savedV, subject: null })
  })

  it('never lets two saved accounts sharing an email take each other\x27s grant across refresh, launch, or switch', async () => {
    const credA = credential('sub-a', 1, 'shared@example.invalid')
    const credB = credential('sub-b', 2, 'shared@example.invalid')
    const h = harness(credA)
    const idA = (await h.service.addCurrentAccount()).activeAccountId!
    h.setNative(credB)
    const idB = (await h.service.addCurrentAccount()).activeAccountId!
    await h.service.selectAccount(idA)

    // Subjectless rotated login with the shared email must not overwrite either A or B.
    const rotated = refreshedWithoutIdToken(3, 'refresh-rotated', 'shared@example.invalid')
    h.setNative(rotated)
    await expect(h.service.removeAccount(idB)).rejects.toThrow('Switch agy')
    expect((await h.service.listAccounts()).activeAccountId).toBeNull()
    expect(h.getVault().accounts).toMatchObject([
      { id: idA, subject: 'sub-a', credentials: credA },
      { id: idB, subject: 'sub-b', credentials: credB }
    ])

    // Switch readback verification must reject an ambiguous same-email grant arriving after publication.
    const origWrite = h.backend.write
    h.backend.write = vi.fn(async (_contents, expected) => {
      await origWrite(rotated, expected)
    })
    await expect(h.service.selectAccount(idB)).rejects.toThrow('could not be verified')
    expect(h.getVault().accounts).toMatchObject([
      { id: idA, subject: 'sub-a', credentials: credA },
      { id: idB, subject: 'sub-b', credentials: credB }
    ])
  })
})
