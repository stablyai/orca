import { describe, expect, it, vi } from 'vitest'
import { readAgyCredentialEmail } from './native-credential-codec'
import { parseAntigravityWindowsSnapshot } from './native-windows-token-decode'
import { readAntigravityUsageSnapshot } from './native-account-usage-reading'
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

  it('never overwrites a saved grant or passes switch readback verification on an email-only match', async () => {
    const h = harness(credential('sub-a', 1, 'a@example.invalid'))
    const idA = (await h.service.addCurrentAccount()).activeAccountId!

    // Subjectless B arrives with a different refresh token and A's email: listing must not overwrite A's grant.
    const subjectlessB = refreshedWithoutIdToken(2, 'refresh-b', 'a@example.invalid')
    h.setNative(subjectlessB)
    expect((await h.service.listAccounts()).activeAccountId).toBe(idA)
    expect(h.getVault().accounts[0].credentials).toBe(credential('sub-a', 1, 'a@example.invalid'))

    // When B later supplies its distinct subject on refresh-b, saving creates B while A keeps refresh-1.
    const namedB = credential('sub-b', 2, 'a@example.invalid').replace('refresh-2', 'refresh-b')
    h.setNative(namedB)
    const afterSaveB = await h.service.addCurrentAccount()
    expect(afterSaveB.accounts).toHaveLength(2)
    expect(h.getVault().accounts).toMatchObject([
      { id: idA, subject: 'sub-a', credentials: credential('sub-a', 1, 'a@example.invalid') },
      { subject: 'sub-b', credentials: namedB }
    ])

    // Switch readback verification must reject a different same-email grant arriving after publication.
    const origWrite = h.backend.write
    h.backend.write = vi.fn(async (_contents, expected) => {
      await origWrite(subjectlessB, expected)
    })
    await expect(h.service.selectAccount(idA)).rejects.toThrow('could not be verified')
    expect(h.getVault().accounts.find((a) => a.id === idA)?.credentials).toBe(
      credential('sub-a', 1, 'a@example.invalid')
    )
  })

  it('resolves same-email ambiguity consistently across listing, launch, manual select, save, and quota reading', async () => {
    const h = harness(credential('sub-a', 1, 'shared@example.invalid'))
    await h.service.addCurrentAccount()
    h.setNative(credential('sub-b', 2, 'shared@example.invalid'))
    const idB = (await h.service.addCurrentAccount()).activeAccountId!
    await h.service.selectAccount(idB)

    // Ambiguous rotated subjectless login matching both A and B by email only.
    const ambiguous = refreshedWithoutIdToken(3, 'refresh-rotated', 'shared@example.invalid')
    h.setNative(ambiguous)

    // 1. Listing gives no activeAccountId.
    expect((await h.service.listAccounts()).activeAccountId).toBeNull()
    // 2. Launch rejects as ambiguous.
    await expect(h.service.prepareForLaunch()).rejects.toThrow('native Antigravity account changed')
    // 3. Save with B as replaced selection refuses instead of hijacking to A.
    await expect(h.service.addCurrentAccount({ replacing: idB })).rejects.toThrow(
      'native Antigravity account changed'
    )
    expect(h.getVault().selectedAccountId).toBe(idB)
    // 4. Quota snapshot attributes no accountId (never picks A by vault order).
    const snap = await h.service.runPromptFreeUsageOp((deps) =>
      readAntigravityUsageSnapshot(deps, { runtime: 'host', wslDistro: null })
    )
    expect(snap?.login).toMatchObject({ kind: 'credential', accountId: null })
    // 5. Manual selection of B writes B's credentials instead of skipping write on email match.
    vi.mocked(h.backend.write).mockClear()
    const selectedB = await h.service.selectAccount(idB)
    expect(h.backend.write).toHaveBeenCalledTimes(1)
    expect(h.getNative()).toBe(credential('sub-b', 2, 'shared@example.invalid'))
    expect(selectedB.activeAccountId).toBe(idB)
  })

  it('uses consistent field-order precedence between readAgyCredentialEmail and Windows token decoding', () => {
    const mixed = JSON.stringify({
      auth_method: 'consumer',
      id_token_email: 'first@example.invalid',
      ID_TOKEN_EMAIL: 'second@example.invalid',
      token: {
        access_token: 'synthetic-1',
        refresh_token: 'refresh-1',
        expiry: '2030-01-01T00:00:01Z'
      }
    })
    expect(readAgyCredentialEmail(mixed)).toBe('second@example.invalid')
    expect(parseAntigravityWindowsSnapshot(mixed).credentialEmail).toBe('second@example.invalid')
  })
})
