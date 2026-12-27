// This host's Google connector: the client it signs in with, the accounts signed in on it, and the
// sign-in flows a client starts here. Only the client that started a flow can see or answer it.
import { googleClientView, type GoogleClientView } from '../../shared/google/google-client-config'
import { googleClientFile, parseGoogleClientFile } from './google-client-file'
import { sliceAtCodeUnitLimit } from '../../shared/text/surrogate-safe-text-slice'
import type {
  GoogleAccountView,
  GoogleClientKeyState,
  GoogleSignInPrompt,
  GoogleSignInStatus
} from '../../shared/google/google-connect-types'
import {
  GOOGLE_DEFAULT_CHOICES,
  googleChoicesForSignIn,
  grantedGoogleChoices,
  type GoogleServiceChoice
} from '#shared/google/google-scopes'
import { CallerOwnedSignInFlows } from '../runtime/caller-owned-sign-in-flows'
import { HostCopyError } from '../../shared/host-copy/host-copy-error'
import {
  googleAccessToken,
  GoogleAccountUnavailableError,
  googleRefusalText
} from './google-account-tokens'
import {
  hasGoogleAccount,
  listGoogleAccounts,
  readGoogleAccount,
  removeGoogleAccount,
  resolveGoogleClient,
  resolveGoogleDefaultAccount,
  saveGoogleAccount,
  saveGoogleDefaultAccount,
  saveImportedGoogleClient,
  type GoogleAccountRecord
} from './google-credential-store'
import { googleReadOnlyClientError } from './google-sign-in-grants'
import { checkGoogleServices } from './google-readiness'
import { googleReadinessRecovery } from './google-readiness-recovery'
import { googleCallbackQuery, googlePromptExpectation } from './google-sign-in-return'
import {
  GOOGLE_SIGN_IN_TTL_MS,
  runGoogleSignIn,
  type GoogleSignInDeps,
  type GoogleSignInOptions
} from './google-sign-in-run'
import { checkGoogleClientKey } from './google-client-check'
import { defaultGoogleHttp, revokeGoogleToken } from './google-token-endpoint'

// One flow per route and services, so a start asking for something else is told one is running.
type Route = `${string}:${string}`

const NO_SIGN_IN_WAITING = 'No Google sign-in is waiting on this computer. Start one in Orca.'

export function googleAccountView(record: GoogleAccountRecord): GoogleAccountView {
  return {
    email: record.email,
    status: record.status,
    ...(record.reason ? { reason: record.reason } : {}),
    ...(record.googleError ? { googleError: googleRefusalText(record.googleError) } : {}),
    services: record.services,
    ...(record.choices?.includes('gmail-readonly') ? { choices: record.choices } : {}),
    ...(record.checkedAt ? { checkedAt: record.checkedAt } : {}),
    connectedAt: record.connectedAt,
    app: {
      clientId: record.client.clientId,
      ...(record.projectId ? { projectId: record.projectId } : {})
    }
  }
}

export class GoogleConnect {
  private readonly flows: CallerOwnedSignInFlows<
    Route,
    GoogleSignInPrompt,
    string,
    { account: GoogleAccountView },
    GoogleSignInOptions
  >
  private readonly deps: GoogleSignInDeps
  private keyCheck: { key: string; state: GoogleClientKeyState } | null = null
  private readonly recoverReadiness: ReturnType<typeof googleReadinessRecovery>

  constructor(deps: Partial<GoogleSignInDeps> = {}) {
    this.deps = {
      http: deps.http ?? defaultGoogleHttp,
      now: deps.now ?? Date.now,
      client: deps.client ?? resolveGoogleClient,
      ...(deps.openBrowser ? { openBrowser: deps.openBrowser } : {})
    }
    this.recoverReadiness = googleReadinessRecovery(this.deps)
    this.flows = new CallerOwnedSignInFlows(
      async (_route, channel, options) => {
        if (!options) {
          throw new HostCopyError('googleSignInNotStarted')
        }
        // Kept before a reconnect saves a newer connectedAt, and after a first account is saved.
        await resolveGoogleDefaultAccount()
        const record = await runGoogleSignIn(this.deps, options, channel)
        await resolveGoogleDefaultAccount()
        return { account: googleAccountView(record) }
      },
      {
        acceptsPrompt: () => true,
        acceptsCode: (prompt) => prompt !== undefined,
        // A returned address is checked against its own flow's prompt, and only its query is kept.
        readCode: (prompt, address) => {
          if (!prompt || this.deps.now() > prompt.expiresAt) {
            throw new Error(NO_SIGN_IN_WAITING)
          }
          return googleCallbackQuery(address, googlePromptExpectation(prompt))
        },
        describeFailure: (message) => ({ error: sliceAtCodeUnitLimit(message, 600) }),
        busyMessage:
          'A Google sign-in is already running on this computer. Finish or cancel it first.',
        // Google's page is often finished at this computer while the phone that started it sleeps; its
        // link still ends the flow. The extra minute covers picking the app and the exchange after Allow.
        ownerSilenceMs: GOOGLE_SIGN_IN_TTL_MS + 60_000
      }
    )
  }

  /** Asks Google whether the saved key still works; a clear answer is kept for this key. */
  async checkClient(): Promise<GoogleClientKeyState | null> {
    const client = await this.deps.client()
    if (!client) {
      return null
    }
    const state = await checkGoogleClientKey(this.deps.http, client)
    if (state !== 'unknown') {
      this.keyCheck = { key: keyOf(client), state }
    }
    return state
  }

  /** The last clear check of the saved key, if it was this key. */
  async clientCheck(): Promise<GoogleClientKeyState | null> {
    const client = await this.deps.client()
    return client && this.keyCheck?.key === keyOf(client) ? this.keyCheck.state : null
  }

  async client(): Promise<GoogleClientView | null> {
    const client = await this.deps.client()
    return client ? googleClientView(client) : null
  }

  async importClient(fileText: string): Promise<GoogleClientView> {
    const parsed = parseGoogleClientFile(fileText)
    if (!parsed.ok) {
      throw new HostCopyError(parsed.messageCode, parsed.messageParams)
    }
    const { clientId, clientSecret, projectId } = parsed
    const config = {
      clientId,
      clientSecret,
      ...(projectId ? { projectId } : {}),
      source: 'imported' as const,
      savedAt: this.deps.now()
    }
    await saveImportedGoogleClient(config)
    return googleClientView(config)
  }

  /** The client as a Desktop app file, for an admin to hand to teammates. */
  async exportClient(): Promise<string> {
    const client = await this.deps.client()
    if (!client) {
      throw new Error('There is no Google client on this computer to export.')
    }
    return googleClientFile(client)
  }

  async accounts(options?: {
    recoverMissingGmail: true
    only?: (email: string) => boolean
  }): Promise<GoogleAccountView[]> {
    const listed = await listGoogleAccounts()
    const entries = options?.recoverMissingGmail
      ? await this.recoverReadiness(listed, options.only)
      : listed
    return entries.map((entry) =>
      'record' in entry
        ? googleAccountView(entry.record)
        : {
            email: entry.email,
            status: 'reconnect',
            reason: `${entry.unreadable} Or connect it again to replace it.`,
            services: [],
            connectedAt: 0
          }
    )
  }

  /** The account calls and triggers without `--account` use. */
  defaultAccount(): Promise<string | null> {
    return resolveGoogleDefaultAccount()
  }

  setDefaultAccount(email: string): Promise<string> {
    return saveGoogleDefaultAccount(email)
  }

  /** Re-reads every connected account's services; a grant Google ended shows as Reconnect. */
  async checkAccounts(only?: (email: string) => boolean): Promise<GoogleAccountView[]> {
    const deps = { http: this.deps.http, now: this.deps.now }
    // `only`: the accounts worth checking (a bot's own); the rest keep their last check.
    const listed = (await listGoogleAccounts()).filter(({ email }) => !only || only(email))
    await Promise.all(
      listed.map(async ({ email }) => {
        // An unreadable account is listed as Reconnect; googleAccessToken says it isn't connected.
        try {
          const accessToken = await googleAccessToken(email, deps)
          const record = await readGoogleAccount(email)
          if (!record?.refreshToken) {
            return
          }
          const services = await checkGoogleServices({
            http: this.deps.http,
            accessToken,
            grantedScopes: record.grantedScopes,
            choices: record.choices ?? grantedGoogleChoices(record.grantedScopes),
            ...(record.projectId ? { projectId: record.projectId } : {})
          })
          // A refresh that ended the grant during the probes wins.
          await saveGoogleAccount(
            { ...record, services, checkedAt: this.deps.now() },
            record.refreshToken
          )
        } catch (error) {
          if (!(error instanceof GoogleAccountUnavailableError)) {
            throw error
          }
        }
      })
    )
    return this.accounts()
  }

  /**
   * `services` defaults to what the named account already has, else everything; a named account
   * keeps what it has, so adding a service asks Google for the union.
   */
  async startSignIn(
    owner: string,
    request: Omit<GoogleSignInOptions, 'choices' | 'gmailExplicit' | 'implicitDefault'> & {
      services?: readonly GoogleServiceChoice[]
      allowDefaultRetry?: boolean
    }
  ): Promise<GoogleSignInStatus> {
    const { services, allowDefaultRetry = true, ...requested } = request
    const implicitDefault = allowDefaultRetry && !requested.loginHint && services === undefined
    const defaultEmail = implicitDefault ? await resolveGoogleDefaultAccount() : null
    const defaultRecord = defaultEmail ? await readGoogleAccount(defaultEmail) : null
    const defaultChoices = defaultRecord
      ? (defaultRecord.choices ?? grantedGoogleChoices(defaultRecord.grantedScopes))
      : []
    const useDefault = defaultChoices.includes('gmail-readonly')
    const rest = useDefault ? { ...requested, loginHint: defaultEmail! } : requested
    const existing = useDefault
      ? defaultRecord
      : rest.loginHint
        ? await readGoogleAccount(rest.loginHint)
        : null
    const had = existing ? (existing.choices ?? grantedGoogleChoices(existing.grantedScopes)) : []
    if (rest.legacyClient && services?.includes('gmail') && had.includes('gmail-readonly')) {
      throw googleReadOnlyClientError(rest.legacyClient)
    }
    const choices = googleChoicesForSignIn(
      services ?? (had.length > 0 ? had : GOOGLE_DEFAULT_CHOICES),
      had
    )
    const gmailExplicit =
      services?.some((choice) => choice === 'gmail' || choice === 'gmail-readonly') ?? false
    const options: GoogleSignInOptions = { ...rest, choices, gmailExplicit, implicitDefault }
    const back =
      options.callerLoopbackPort === undefined ? 'host' : `caller-${options.callerLoopbackPort}`
    // The account and app pick the client, so a start for another one isn't this flow.
    const account = options.loginHint?.toLowerCase() ?? 'new'
    const route: Route = `${back}:${account}:${options.currentApp ? 'current' : 'own'}:${gmailExplicit}:${implicitDefault}:${options.legacyClient ?? 'current'}:${choices.join(',')}`
    return toWire(this.flows.start(owner, route, options))
  }

  async waitSignIn(
    owner: string,
    flowId: string,
    afterRevision: number,
    signal?: AbortSignal
  ): Promise<GoogleSignInStatus> {
    return toWire(await this.flows.wait(owner, flowId, afterRevision, signal))
  }

  /**
   * Takes the address the browser ended on, pasted or relayed by an older desktop, only for the
   * sign-in this owner started and still waits on; a wrong one is refused without spending it.
   */
  finishSignIn(owner: string, flowId: string, callbackUrl: string): GoogleSignInStatus {
    return toWire(this.flows.submitCode(owner, flowId, callbackUrl))
  }

  async cancelSignIn(owner: string, flowId: string): Promise<GoogleSignInStatus> {
    return toWire(await this.flows.cancel(owner, flowId))
  }

  /**
   * Removes the account from this host; `revoke` also cancels the grant at Google first. Removing the
   * default promotes the oldest account left.
   */
  async disconnect(
    email: string,
    revoke: boolean
  ): Promise<{ removed: string; revoked: boolean | null; defaultAccount: string | null }> {
    if (!(await hasGoogleAccount(email))) {
      throw new Error(`${email} isn't connected on this computer.`)
    }
    // An account this host can't read is still removed; there is no token here to revoke.
    const record = await readGoogleAccount(email)
    let revoked: boolean | null = null
    if (revoke) {
      const token = record?.refreshToken ?? record?.accessToken
      revoked = token
        ? await revokeGoogleToken(this.deps.http, token).catch(() => false)
        : record !== null
    }
    await removeGoogleAccount(email)
    return { removed: email.toLowerCase(), revoked, defaultAccount: await this.defaultAccount() }
  }
}

function toWire(status: {
  flowId: string
  revision: number
  phase: GoogleSignInStatus['phase']
  prompt?: GoogleSignInPrompt
  error?: string
  errorCode?: string
  errorParams?: Record<string, string>
  account?: GoogleAccountView
}): GoogleSignInStatus {
  return {
    flowId: status.flowId,
    revision: status.revision,
    phase: status.phase,
    ...(status.prompt ? { prompt: status.prompt } : {}),
    ...(status.error ? { error: status.error } : {}),
    ...(status.errorCode ? { errorCode: status.errorCode } : {}),
    ...(status.errorParams ? { errorParams: status.errorParams } : {}),
    ...(status.account ? { account: status.account } : {})
  }
}

/** A key is new on every import, even of the same client. */
const keyOf = (client: { clientId: string; savedAt: number }): string =>
  `${client.clientId}:${client.savedAt}`

export { installGoogleConnect } from './google-connect-slot'
