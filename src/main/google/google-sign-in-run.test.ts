import { mkdtempSync, rmSync } from 'node:fs'
import type * as os from 'node:os'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { googleAccountServiceChoices, type GoogleServiceChoice } from '#shared/google/google-scopes'

const home = vi.hoisted(() => ({ dir: '' }))
vi.mock('node:os', async (actual) => ({
  ...(await actual<typeof os>()),
  homedir: () => home.dir
}))

const { readGoogleAccount, saveGoogleAccount } = await import('./google-credential-store')
const { runGoogleSignIn } = await import('./google-sign-in-run')
const { googleAccountView, GoogleConnect } = await import('./google-connect')
const { googleAccountApp } = await import('../../shared/google/google-account-app')

const CURRENT = {
  clientId: 'current-id',
  clientSecret: 'current-secret',
  projectId: 'current-project',
  source: 'imported' as const,
  savedAt: 1
}
const OWN = { clientId: 'own-id', clientSecret: 'own-secret' }

function idToken(email: string): string {
  const claims = Buffer.from(JSON.stringify({ sub: `sub-${email}`, email })).toString('base64url')
  return `e30.${claims}.sig`
}

/** Signs in through a fake Google that answers as `signedInAs`; returns the app each step used. */
async function signIn(
  signedInAs: string,
  loginHint?: string,
  {
    goneApps = [],
    currentApp = false,
    implicitDefault = false,
    legacyClient,
    signal = new AbortController().signal,
    duringProbe,
    choices = [],
    scope = 'openid email'
  }: {
    goneApps?: string[]
    currentApp?: boolean
    implicitDefault?: boolean
    legacyClient?: 'phone' | 'desktop'
    signal?: AbortSignal
    duringProbe?: () => void | Promise<void>
    choices?: GoogleServiceChoice[]
    scope?: string | null
  } = {}
) {
  const used: { authorize?: string; exchange?: string; url?: string } = {}
  const http: typeof fetch = async (input, init) => {
    const url = String(input)
    if (url.startsWith('https://oauth2.googleapis.com/token')) {
      const form = new URLSearchParams(String(init?.body))
      if (form.get('code') === 'orca-key-check') {
        const gone = goneApps.includes(form.get('client_id') ?? '')
        return Response.json({ error: gone ? 'invalid_client' : 'invalid_grant' }, { status: 400 })
      }
      used.exchange = new URLSearchParams(String(init?.body)).get('client_id') ?? undefined
      return Response.json({
        access_token: 'access',
        expires_in: 3600,
        refresh_token: 'refresh',
        ...(scope === null ? {} : { scope }),
        id_token: idToken(signedInAs)
      })
    }
    await duringProbe?.()
    return Response.json({})
  }
  let returned: (query: string) => void = () => {}
  const record = await runGoogleSignIn(
    { http, now: () => 1_000, client: () => CURRENT },
    {
      callerLoopbackPort: 4567,
      choices,
      implicitDefault,
      legacyClient,
      openBrowser: false,
      ...(loginHint ? { loginHint } : {}),
      ...(currentApp ? { currentApp } : {})
    },
    {
      signal,
      stopped: () => (signal.aborted ? 'cancelled' : null),
      onPrompt: (prompt) => {
        const url = new URL(prompt.authorizeUrl)
        used.authorize = url.searchParams.get('client_id') ?? undefined
        used.url = url.toString()
        returned(`?state=${url.searchParams.get('state')}&code=the-code`)
      },
      nextCode: () => new Promise((resolve) => (returned = resolve))
    }
  )
  return { record, used }
}

async function saveAccount(email: string): Promise<void> {
  await saveGoogleAccount({
    email,
    client: OWN,
    projectId: 'own-project',
    refreshToken: null,
    accessToken: null,
    expiresAt: 0,
    grantedScopes: [],
    status: 'reconnect',
    services: [],
    connectedAt: 500
  })
}

async function saveGrantedAccount(
  email: string,
  gmail: 'gmail' | 'gmail-readonly',
  extraScopes: string[] = [],
  extraChoices: GoogleServiceChoice[] = []
): Promise<void> {
  await saveGoogleAccount({
    email,
    client: OWN,
    refreshToken: 'old-refresh',
    accessToken: 'old-access',
    expiresAt: 5000,
    grantedScopes: [
      `https://www.googleapis.com/auth/${gmail === 'gmail' ? 'gmail.modify' : 'gmail.readonly'}`,
      ...extraScopes
    ],
    choices: [gmail, ...extraChoices],
    status: 'connected',
    services: [],
    connectedAt: 500
  })
}

beforeEach(() => {
  home.dir = mkdtempSync(join(tmpdir(), 'google-sign-in-run-'))
})

afterEach(() => {
  rmSync(home.dir, { recursive: true, force: true })
})

describe('the Google app a sign-in goes through', () => {
  it('is the saved account’s own app when it signs in again', async () => {
    await saveAccount('me@gmail.com')
    const { record, used } = await signIn('me@gmail.com', 'me@gmail.com')
    expect(used.authorize).toBe('own-id')
    expect(used.exchange).toBe('own-id')
    expect(record.client).toEqual(OWN)
    expect(record.projectId).toBe('own-project')
    // Its API links and admin requests name that app too, and the view never carries its secret.
    const view = googleAccountView(record)
    expect(googleAccountApp(view, CURRENT)).toEqual({
      clientId: 'own-id',
      projectId: 'own-project'
    })
    expect(JSON.stringify(view)).not.toContain('own-secret')
  })

  it('saves the account Google returned with the app that signed it in', async () => {
    await saveAccount('me@gmail.com')
    const { record } = await signIn('other@gmail.com', 'me@gmail.com')
    expect(record.email).toBe('other@gmail.com')
    expect((await readGoogleAccount('other@gmail.com'))?.client).toEqual(OWN)
    expect((await readGoogleAccount('me@gmail.com'))?.client).toEqual(OWN)
  })
})

describe('read-only Gmail authorization', () => {
  it('does not upgrade read-only Gmail when the owner cancels during the readiness check', async () => {
    await saveGrantedAccount('reader@gmail.com', 'gmail-readonly')
    const before = await readGoogleAccount('reader@gmail.com')
    const controller = new AbortController()
    await expect(
      signIn('reader@gmail.com', 'reader@gmail.com', {
        choices: ['gmail'],
        scope: 'openid email https://www.googleapis.com/auth/gmail.modify',
        signal: controller.signal,
        duringProbe: () => controller.abort()
      })
    ).rejects.toMatchObject({ name: 'AbortError' })
    expect(await readGoogleAccount('reader@gmail.com')).toEqual(before)
  })

  it('does not reconnect a mailbox removed while its Gmail upgrade is being checked', async () => {
    await saveGrantedAccount('reader@gmail.com', 'gmail-readonly')
    const connect = new GoogleConnect()
    await expect(
      signIn('reader@gmail.com', 'reader@gmail.com', {
        choices: ['gmail'],
        scope: 'openid email https://www.googleapis.com/auth/gmail.modify',
        duringProbe: async () => {
          await connect.disconnect('reader@gmail.com', false)
        }
      })
    ).rejects.toMatchObject({ data: { hostCopy: { code: 'googleExistingGrantAtRisk' } } })
    expect(await readGoogleAccount('reader@gmail.com')).toBeNull()
  })

  it('retains read-only Gmail when reconnecting before readiness can be recovered', async () => {
    await saveGrantedAccount('reader@gmail.com', 'gmail-readonly')
    const connect = new GoogleConnect({ client: () => ({ ...CURRENT, ...OWN }) })
    const [account] = await connect.accounts()
    expect(googleAccountServiceChoices(account)).toEqual(['gmail-readonly'])
  })

  it('refuses a full Gmail reconnect from a paired desktop that cannot show the saved mode', async () => {
    await saveGrantedAccount('reader@gmail.com', 'gmail-readonly')
    const connect = new GoogleConnect({ client: () => ({ ...CURRENT, ...OWN }) })
    const start = connect.startSignIn('paired', {
      openBrowser: false,
      callerLoopbackPort: 4567,
      loginHint: 'reader@gmail.com',
      services: ['gmail'],
      legacyClient: 'desktop'
    })
    try {
      await expect(start).rejects.toThrow(/update orca/i)
    } finally {
      const flow = await start.catch(() => null)
      if (flow) {
        await connect.cancelSignIn('paired', flow.flowId)
      }
    }
  })

  it('uses the saved default account’s read-only Gmail scope for an unqualified sign-in', async () => {
    await saveGrantedAccount('reader@gmail.com', 'gmail-readonly')
    const connect = new GoogleConnect({ client: () => ({ ...CURRENT, ...OWN }) })
    const started = await connect.startSignIn('owner', {
      openBrowser: false,
      callerLoopbackPort: 4567
    })
    let status = started
    while (status.phase === 'starting') {
      status = await connect.waitSignIn('owner', status.flowId, status.revision)
    }
    const url = new URL(status.prompt!.authorizeUrl)
    expect(url.searchParams.get('login_hint')).toBe('reader@gmail.com')
    expect(
      url.searchParams
        .get('scope')
        ?.split(' ')
        .filter((scope) => scope.includes('gmail.'))
    ).toEqual(['https://www.googleapis.com/auth/gmail.readonly'])
    await connect.cancelSignIn('owner', status.flowId)

    status = await connect.startSignIn('owner', {
      openBrowser: false,
      callerLoopbackPort: 4567,
      fromCli: false
    })
    while (status.phase === 'starting') {
      status = await connect.waitSignIn('owner', status.flowId, status.revision)
    }
    const legacy = new URL(status.prompt!.authorizeUrl)
    expect(legacy.searchParams.get('login_hint')).toBeNull()
    expect(legacy.searchParams.get('scope')?.split(' ')).toContain(
      'https://www.googleapis.com/auth/gmail.modify'
    )
    await connect.cancelSignIn('owner', status.flowId)
  })

  it('retains a saved read-only account if implicit default consent selected it with full Gmail', async () => {
    await saveGrantedAccount('reader@gmail.com', 'gmail-readonly')
    const before = await readGoogleAccount('reader@gmail.com')
    await expect(
      signIn('reader@gmail.com', undefined, {
        choices: ['gmail'],
        implicitDefault: true,
        scope: 'openid email https://www.googleapis.com/auth/gmail.modify'
      })
    ).rejects.toMatchObject({
      data: {
        hostCopy: {
          code: 'googleExistingGrantAtRisk',
          params: { retryAccount: 'reader@gmail.com' }
        }
      }
    })
    expect(await readGoogleAccount('reader@gmail.com')).toEqual(before)
  })

  it('does not apply the default mailbox’s Gmail mode to an existing account chosen in Add another account', async () => {
    await saveGrantedAccount('reader@gmail.com', 'gmail-readonly')
    const before = await readGoogleAccount('reader@gmail.com')
    const connect = new GoogleConnect({
      client: () => CURRENT,
      http: async () =>
        Response.json({
          access_token: 'broader-access',
          expires_in: 3600,
          refresh_token: 'replacement',
          scope: 'openid email https://www.googleapis.com/auth/gmail.modify',
          id_token: idToken('reader@gmail.com')
        })
    })
    let status = await connect.startSignIn('desktop', {
      openBrowser: false,
      callerLoopbackPort: 4567,
      fromCli: false,
      services: ['gmail']
    })
    while (status.phase === 'starting') {
      status = await connect.waitSignIn('desktop', status.flowId, status.revision)
    }
    const state = new URL(status.prompt!.authorizeUrl).searchParams.get('state')
    status = connect.finishSignIn(
      'desktop',
      status.flowId,
      `${status.prompt!.redirectUri}?state=${state}&code=the-code`
    )
    while (status.phase === 'verifying' || status.phase === 'waiting') {
      status = await connect.waitSignIn('desktop', status.flowId, status.revision)
    }
    expect(status).toMatchObject({ phase: 'failed', errorCode: 'googleExistingGrantAtRisk' })
    expect(await readGoogleAccount('reader@gmail.com')).toEqual(before)
  })

  it('retries the selected account with its own choices without losing extra services', async () => {
    await saveGrantedAccount(
      'other@gmail.com',
      'gmail',
      ['https://www.googleapis.com/auth/calendar.events'],
      ['calendar']
    )
    const before = await readGoogleAccount('other@gmail.com')
    await expect(
      signIn('other@gmail.com', 'reader@gmail.com', {
        choices: ['gmail-readonly'],
        implicitDefault: true,
        scope: 'openid email https://www.googleapis.com/auth/gmail.readonly'
      })
    ).rejects.toMatchObject({
      data: {
        hostCopy: {
          code: 'googleExistingGrantAtRisk',
          params: { retryAccount: 'other@gmail.com' }
        }
      }
    })
    expect(await readGoogleAccount('other@gmail.com')).toEqual(before)
    await expect(
      signIn('other@gmail.com', 'reader@gmail.com', {
        choices: ['gmail-readonly'],
        implicitDefault: true,
        scope: 'openid email https://www.googleapis.com/auth/gmail.modify'
      })
    ).rejects.toMatchObject({ data: { hostCopy: { code: 'googleReadOnlyGrantTooBroad' } } })
    expect(await readGoogleAccount('other@gmail.com')).toEqual(before)
  })

  it('requests read-only Gmail without including previously granted scopes', async () => {
    const { record, used } = await signIn('reader@gmail.com', undefined, {
      choices: ['gmail-readonly'],
      scope: 'openid email https://www.googleapis.com/auth/gmail.readonly'
    })
    const url = new URL(used.url!)
    expect(
      url.searchParams
        .get('scope')
        ?.split(' ')
        .filter((scope) => scope.includes('gmail.'))
    ).toEqual(['https://www.googleapis.com/auth/gmail.readonly'])
    expect(url.searchParams.get('include_granted_scopes')).not.toBe('true')
    expect(record.choices).toContain('gmail-readonly')
    expect(record.services).toContainEqual({ service: 'gmail', state: 'ready' })
  })

  it('does not replace an account if Google grants write access to a read-only sign-in', async () => {
    await saveAccount('reader@gmail.com')
    const before = await readGoogleAccount('reader@gmail.com')
    await expect(
      signIn('reader@gmail.com', undefined, {
        choices: ['gmail-readonly'],
        scope: 'openid email https://www.googleapis.com/auth/gmail.modify'
      })
    ).rejects.toThrow('Google granted broader Gmail access than requested.')
    expect(await readGoogleAccount('reader@gmail.com')).toEqual(before)
  })

  it('does not replace an account when Google omits the granted scope', async () => {
    await saveGrantedAccount('reader@gmail.com', 'gmail-readonly')
    const before = await readGoogleAccount('reader@gmail.com')
    await expect(
      signIn('reader@gmail.com', 'reader@gmail.com', {
        choices: ['gmail-readonly'],
        scope: null
      })
    ).rejects.toMatchObject({ data: { hostCopy: { code: 'googleReadOnlyGrantUnconfirmed' } } })
    expect(await readGoogleAccount('reader@gmail.com')).toEqual(before)
  })

  it.each([
    'openid email https://www.googleapis.com/auth/gmail.readonly',
    'openid email https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.calendarlist.readonly https://www.googleapis.com/auth/calendar.events.freebusy'
  ])('keeps a previous grant when Google returns incomplete scope %s', async (scope) => {
    await saveGrantedAccount(
      'reader@gmail.com',
      'gmail-readonly',
      [
        'https://www.googleapis.com/auth/calendar.events',
        'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
        'https://www.googleapis.com/auth/calendar.events.freebusy',
        'https://www.googleapis.com/auth/contacts.readonly'
      ],
      ['calendar']
    )
    const before = await readGoogleAccount('reader@gmail.com')
    await expect(
      signIn('reader@gmail.com', 'reader@gmail.com', {
        choices: ['gmail-readonly', 'calendar'],
        scope
      })
    ).rejects.toMatchObject({ data: { hostCopy: { code: 'googleExistingGrantAtRisk' } } })
    expect(await readGoogleAccount('reader@gmail.com')).toEqual(before)
  })

  it('does not change another saved account’s Gmail mode when the chooser returns it', async () => {
    await saveGrantedAccount('other@gmail.com', 'gmail')
    const before = await readGoogleAccount('other@gmail.com')
    await expect(
      signIn('other@gmail.com', 'reader@gmail.com', {
        choices: ['gmail-readonly'],
        scope: 'openid email https://www.googleapis.com/auth/gmail.readonly'
      })
    ).rejects.toMatchObject({ data: { hostCopy: { code: 'googleExistingGrantAtRisk' } } })
    expect(await readGoogleAccount('other@gmail.com')).toEqual(before)
  })

  it('does not broaden another saved account’s Gmail mode when the chooser returns it', async () => {
    await saveGrantedAccount('other@gmail.com', 'gmail-readonly')
    const before = await readGoogleAccount('other@gmail.com')
    await expect(
      signIn('other@gmail.com', 'manager@gmail.com', {
        choices: ['gmail'],
        scope: 'openid email https://www.googleapis.com/auth/gmail.modify'
      })
    ).rejects.toMatchObject({ data: { hostCopy: { code: 'googleExistingGrantAtRisk' } } })
    expect(await readGoogleAccount('other@gmail.com')).toEqual(before)
  })

  it('retains a working Gmail grant if the new read-only grant omits Gmail', async () => {
    await saveGrantedAccount('reader@gmail.com', 'gmail-readonly')
    const before = await readGoogleAccount('reader@gmail.com')
    await expect(
      signIn('reader@gmail.com', 'reader@gmail.com', {
        choices: ['gmail-readonly'],
        scope: 'openid email'
      })
    ).rejects.toMatchObject({ data: { hostCopy: { code: 'googleExistingGrantAtRisk' } } })
    expect(await readGoogleAccount('reader@gmail.com')).toEqual(before)
  })

  it('keeps existing permissions when switching away from read-only Gmail gets partial consent', async () => {
    await saveGrantedAccount(
      'reader@gmail.com',
      'gmail-readonly',
      ['https://www.googleapis.com/auth/calendar.events'],
      ['calendar']
    )
    const before = await readGoogleAccount('reader@gmail.com')
    await expect(
      signIn('reader@gmail.com', 'reader@gmail.com', {
        choices: ['gmail', 'calendar'],
        scope: 'openid email https://www.googleapis.com/auth/gmail.modify'
      })
    ).rejects.toMatchObject({ data: { hostCopy: { code: 'googleExistingGrantAtRisk' } } })
    expect(await readGoogleAccount('reader@gmail.com')).toEqual(before)
  })

  it('protects a saved read-only account chosen during sign-in from an older paired client', async () => {
    await saveGrantedAccount('reader@gmail.com', 'gmail-readonly')
    const before = await readGoogleAccount('reader@gmail.com')
    const fullGmail = {
      choices: ['gmail'] satisfies GoogleServiceChoice[],
      scope: 'openid email https://www.googleapis.com/auth/gmail.modify'
    }
    await expect(
      signIn('reader@gmail.com', undefined, { ...fullGmail, legacyClient: 'phone' })
    ).rejects.toMatchObject({ data: { hostCopy: { code: 'googleReadOnlyPhoneUpdateRequired' } } })
    expect(await readGoogleAccount('reader@gmail.com')).toEqual(before)

    await expect(
      signIn('reader@gmail.com', undefined, { ...fullGmail, legacyClient: 'desktop' })
    ).rejects.toThrow(/update orca/i)
    expect(await readGoogleAccount('reader@gmail.com')).toEqual(before)

    const added = await signIn('new@gmail.com', undefined, { ...fullGmail, legacyClient: 'phone' })
    expect(added.record.choices).toContain('gmail')
    const changed = await signIn('reader@gmail.com', undefined, fullGmail)
    expect(changed.record.choices).toContain('gmail')
  })

  it('allows the owner to narrow Gmail access for the selected account', async () => {
    await saveGrantedAccount('reader@gmail.com', 'gmail')
    const { record } = await signIn('reader@gmail.com', 'reader@gmail.com', {
      choices: ['gmail-readonly'],
      scope: 'openid email https://www.googleapis.com/auth/gmail.readonly'
    })
    expect(record.choices).toEqual(['gmail-readonly'])
    expect((await readGoogleAccount('reader@gmail.com'))?.refreshToken).toBe('refresh')
  })
})
