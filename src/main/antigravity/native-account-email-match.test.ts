import { describe, expect, it } from 'vitest'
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

  it('prefers a strong refresh-token match over an earlier row sharing the same email, and reads case-insensitive ID_TOKEN_EMAIL', async () => {
    const h = harness(credential('sub-a', 1, 'shared@example.invalid'))
    const idA = (await h.service.addCurrentAccount()).activeAccountId!
    h.setNative(credential('sub-b', 2, 'shared@example.invalid'))
    const idB = (await h.service.addCurrentAccount()).activeAccountId!
    await h.service.selectAccount(idA)

    // B refreshes without an id_token; strong refresh-token match must select B, not earlier row A.
    const refreshedB = refreshedWithoutIdToken(3, 'refresh-2', 'shared@example.invalid')
    h.setNative(refreshedB)
    expect((await h.service.listAccounts()).activeAccountId).toBe(idB)
    expect(h.getVault().accounts).toMatchObject([
      { id: idA, subject: 'sub-a', credentials: credential('sub-a', 1, 'shared@example.invalid') },
      { id: idB, subject: 'sub-b', credentials: refreshedB }
    ])
    // Launch restore must restore selected A rather than mistaking B's login for A.
    h.setDriftingAccounts([idB])
    expect(await h.service.prepareForLaunch()).toBe(idA)
    expect(h.getNative()).toBe(credential('sub-a', 1, 'shared@example.invalid'))

    // When neither row strongly matches (rotated refresh token) and both share the email,
    // reconciliation must not overwrite A or B, and launch must block as ambiguous.
    const rotatedShared = refreshedWithoutIdToken(4, 'refresh-rotated-b', 'shared@example.invalid')
    h.setNative(rotatedShared)
    expect((await h.service.listAccounts()).activeAccountId).toBeNull()
    expect(h.getVault().accounts).toMatchObject([
      { id: idA, subject: 'sub-a', credentials: credential('sub-a', 1, 'shared@example.invalid') },
      { id: idB, subject: 'sub-b', credentials: refreshedB }
    ])
    await expect(h.service.prepareForLaunch()).rejects.toThrow('native Antigravity account changed')
    expect(h.getNative()).toBe(rotatedShared)

    // Windows case-insensitive ID_TOKEN_EMAIL is accepted when saving without an id_token.
    const upperEmailCred = JSON.stringify({
      auth_method: 'consumer',
      ID_TOKEN_EMAIL: 'win-upper@example.invalid',
      token: {
        access_token: 'synthetic-win',
        refresh_token: 'refresh-win',
        expiry: '2030-01-01T00:00:05Z'
      }
    })
    h.setNative(upperEmailCred)
    const savedWin = await h.service.addCurrentAccount()
    expect(savedWin.accounts.find((a) => a.id === savedWin.activeAccountId)).toMatchObject({
      email: 'win-upper@example.invalid',
      subject: null
    })
  })
})
