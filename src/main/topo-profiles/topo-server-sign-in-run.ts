import { hostname } from 'node:os'
import {
  isOnTopoCloudOrigin,
  type TopoAccountMachinePlatform,
  type TopoAccountServerStatus,
  type TopoAccountSignInIntent,
  type TopoAccountSignInPrompt
} from '../../shared/topo-account-server-sign-in'
import { HostCopyError } from '../../shared/host-copy/host-copy-error'
import type { CallerOwnedSignInChannel } from '../runtime/caller-owned-sign-in-contract'
import type { TopoAccountService } from './topo-account-service'
import {
  getTopoCloudAuthConfig,
  type TopoCloudAuthConfig
} from './cloud-auth/profile-cloud-auth-config'
import { createTopoCloudPkceSecrets } from './cloud-auth/profile-cloud-pkce'
import { readTopoAccountStorage } from './topo-account-server-status'
import {
  probeTopoServerSignIn,
  type TopoServerSignInProbe
} from './topo-cloud-server-sign-in-probe'
import { cloudConnectLinkEpoch } from './cloud-auth/profile-cloud-connect-attempts'
import {
  closeServerSignInRequest,
  startServerSignInRequest,
  type ServerSignInMoveContext,
  type ServerSignInRequestBody
} from './topo-cloud-server-sign-in-requests'
import {
  ACCOUNT_CHANGED,
  awaitServerSignInApproval,
  type ServerSignInApprovalDeps
} from './topo-server-sign-in-approval'

// Topo Cloud registers this id too (cloud/apps/topo-cloud/src/auth/desktop-clients.ts).
const DEFAULT_SERVER_CLIENT_ID = 'orca-server'
const HOSTED_CODE_PAGE_PATH = '/v1/desktop/auth/server-sign-in/code'
// The cloud's code lives 5 minutes; a flow nobody finishes stops holding the host after 10.
const FLOW_TTL_MS = 10 * 60 * 1000

export type SignInCode = { code: string; state: string; redirectUri: string }
export type SignInResult = { account: TopoAccountServerStatus }
// The flow's kind stays on the host; clients still see only the intent.
export type SignInProvider = TopoAccountSignInIntent | `${TopoAccountSignInIntent}:approve`
type SignInChannel = CallerOwnedSignInChannel<TopoAccountSignInPrompt, SignInCode>

export type TopoServerSignInDeps = {
  account: Pick<
    TopoAccountService,
    'getAuthStatus' | 'signInWithCode' | 'selectOrg' | 'signOut' | 'refreshAuth'
  > &
    Partial<Pick<TopoAccountService, 'onSignOutStarted' | 'signInContext'>>
  probe?: TopoServerSignInProbe
  env?: NodeJS.ProcessEnv
  machineLabel?: () => string
  platform?: NodeJS.Platform
  startRequest?: typeof startServerSignInRequest
  closeRequest?: typeof closeServerSignInRequest
  approval?: ServerSignInApprovalDeps
}

/** Runs one sign-in on the host: the PKCE secrets are made and kept here, and only the exchange
 * result leaves. Paste mode waits for a relayed code; approve mode polls Topo Cloud. */
export async function runServerSignIn(
  deps: TopoServerSignInDeps,
  provider: SignInProvider,
  channel: SignInChannel,
  publish: () => TopoAccountServerStatus
): Promise<SignInResult> {
  // Bound before any await: a sign-out or another sign-in after this point makes this one stale.
  const epoch = cloudConnectLinkEpoch()
  const isSuperseded = (): boolean => cloudConnectLinkEpoch() !== epoch
  const configState = getTopoCloudAuthConfig(deps.env)
  if (!configState.configured) {
    throw new Error(configState.setupMessage)
  }
  const config = configState.config
  const storage = readTopoAccountStorage()
  if (storage.kind === 'refused') {
    throw new Error(`Topo can't save your sign-in on this server: ${storage.reason}`)
  }
  assertMayStart(deps, intentOf(provider))
  const clientId = serverSignInClientId(deps.env)
  const probe = deps.probe ?? probeTopoServerSignIn
  if (!(await probe(config, clientId))) {
    throw new Error("Topo Cloud doesn't support server sign-in yet.")
  }
  const pkce = createTopoCloudPkceSecrets()
  const authorizeOrigin = new URL(config.authorizeEndpoint).origin
  const hostedCodePageUrl = `${authorizeOrigin}${HOSTED_CODE_PAGE_PATH}`
  const binding = {
    clientId,
    scope: config.scope,
    codeChallenge: pkce.codeChallenge,
    codeChallengeMethod: 'S256',
    state: pkce.state,
    nonce: pkce.nonce,
    localProfileId: deps.account.getAuthStatus().activeProfileId,
    machineLabel: (deps.machineLabel ?? hostname)().slice(0, 256),
    machinePlatform: machinePlatform(deps.platform ?? process.platform)
  } satisfies ServerSignInRequestBody
  let reply: { code: string; redirectUri: string }
  if (provider.endsWith(':approve')) {
    reply = await awaitApproval(deps, config, binding, channel, isSuperseded)
  } else {
    channel.onPrompt({
      ...binding,
      authorizeEndpoint: config.authorizeEndpoint,
      authorizeOrigin,
      hostedCodePageUrl
    })
    const pasted = await withDeadline(channel.nextCode(), FLOW_TTL_MS, channel.signal)
    if (pasted.state !== pkce.state) {
      throw new Error('That code belongs to a different sign-in. Start again.')
    }
    reply = pasted
  }
  channel.signal.throwIfAborted()
  if (isSuperseded()) {
    throw new Error(ACCOUNT_CHANGED)
  }
  // The account service checks link ownership against the exchanged identity at commit, and the
  // commit refuses if the epoch moved while the code was being exchanged.
  const result = await deps.account.signInWithCode(
    config,
    {
      code: reply.code,
      codeVerifier: pkce.codeVerifier,
      nonce: pkce.nonce,
      redirectUri: reply.redirectUri,
      state: pkce.state
    },
    { signal: channel.signal, requireSealedStorage: true, expectedLinkEpoch: epoch }
  )
  if (result.status === 'failed' && result.errorCode) {
    // A coded refusal keeps its code, so the flow can hand it to the client beside the English.
    throw new HostCopyError(result.errorCode, result.errorParams)
  }
  if (result.status !== 'connected') {
    throw new Error(
      result.status === 'failed'
        ? describeExchangeFailure(result.error)
        : 'The sign-in was stopped. Start it again.'
    )
  }
  console.info('[topo-account] Signed in')
  return { account: publish() }
}

/** Starts a Topo Cloud sign-in request and waits for the person to approve it in a browser. */
async function awaitApproval(
  deps: TopoServerSignInDeps,
  config: TopoCloudAuthConfig,
  binding: ServerSignInRequestBody,
  channel: SignInChannel,
  isSuperseded: () => boolean
): Promise<{ code: string; redirectUri: string }> {
  const now = deps.approval?.now ?? Date.now
  const request = await (deps.startRequest ?? startServerSignInRequest)(
    config,
    binding,
    channel.signal,
    moveContext(deps)
  )
  // Only show a link on the Topo Cloud this host signs in to.
  if (!isOnTopoCloudOrigin(request.verificationUrl, config.authorizeEndpoint)) {
    throw new Error('Topo Cloud sent a sign-in link for another site. Start again.')
  }
  channel.onPrompt({
    kind: 'approve-in-browser',
    verificationUrl: request.verificationUrl,
    userCode: request.userCode,
    machineLabel: binding.machineLabel,
    expiresAt: now() + request.expiresInSeconds * 1000
  })
  try {
    return await awaitServerSignInApproval({
      config,
      request,
      signal: channel.signal,
      isSuperseded,
      deps: deps.approval
    })
  } catch (error) {
    // Cancelled or replaced: the page in the browser says so instead of waiting to expire.
    if (channel.signal.aborted) {
      void (deps.closeRequest ?? closeServerSignInRequest)(config, request)
    }
    throw error
  }
}

/** For the approval page: the account this host was on, and who its bots' links belong to. */
function moveContext(deps: TopoServerSignInDeps): ServerSignInMoveContext | undefined {
  const context = deps.account.signInContext?.()
  if (!context?.previous && !context?.links) {
    return undefined
  }
  return {
    ...(context.previous
      ? { previousUserId: context.previous.userId, previousEmail: context.previous.email }
      : {}),
    ...(context.links
      ? {
          linkOwnerUserIds: context.links.ownerUserIds.slice(0, MOVE_CONTEXT_MAX_OWNERS),
          linkedBotNames: context.links.botNames.slice(0, MOVE_CONTEXT_MAX_BOT_NAMES)
        }
      : {})
  }
}

// Topo Cloud's limits on these fields; the page names five bots at most.
const MOVE_CONTEXT_MAX_OWNERS = 8
const MOVE_CONTEXT_MAX_BOT_NAMES = 5

function assertMayStart(deps: TopoServerSignInDeps, intent: TopoAccountSignInIntent): void {
  if (intent === 'sign-in' && deps.account.getAuthStatus().state === 'connected') {
    throw new Error('This server is already signed in. Use Switch account to change it.')
  }
}

export function serverSignInClientId(env: NodeJS.ProcessEnv = process.env): string {
  return env.TOPO_CLOUD_SERVER_CLIENT_ID?.trim() || DEFAULT_SERVER_CLIENT_ID
}

export function intentOf(provider: SignInProvider): TopoAccountSignInIntent {
  return provider.startsWith('switch-account') ? 'switch-account' : 'sign-in'
}

function describeExchangeFailure(error: string): string {
  // The cloud spends the code on first use and expires it after five minutes.
  return /^topo_cloud_request_failed_4\d\d$/.test(error)
    ? "Topo Cloud didn't accept that code. It may have expired or already been used. Start again."
    : error
}

function machinePlatform(platform: NodeJS.Platform): TopoAccountMachinePlatform {
  return platform === 'darwin' ? 'macos' : platform === 'win32' ? 'windows' : 'linux'
}

function withDeadline<T>(promise: Promise<T>, ms: number, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('This sign-in expired. Start it again.')), ms)
    timer.unref?.()
    const settle = (): void => clearTimeout(timer)
    signal.addEventListener('abort', settle, { once: true })
    promise.then(
      (value) => {
        settle()
        resolve(value)
      },
      (error: unknown) => {
        settle()
        reject(error)
      }
    )
  })
}
