// The execution host's own `agy acp`: preferred for new chats when it answers as a compatible server.

import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { agentModelCatalogFingerprint } from '../native-chat/agent-model-catalog/agent-model-catalog-fingerprint'
import type { InitializeResponse } from '../acp/generated/acp-protocol.generated'
import { ACP_AUTH_REQUIRED_CODE } from '../acp/launch/acp-auth-error-classifier'
import { AcpAgentError, AcpConnectionClosedError } from '../acp/transport/acp-errors'
import {
  isLegacyAgentSessionAccountHome,
  type AgentSessionAccountHome
} from '../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import {
  compareAppVersions,
  isValidAppVersion
} from '../../shared/app-lifecycle/identity/app-version'
import type { AcpHostBackendInput } from '../acp/launch/acp-launch-contract'
import { resolveProviderChildEnv } from '../provider-process/provider-process-launch'
import {
  openLocalRegularFile,
  readLocalFileBounded
} from '../filesystem/local-file-io/local-regular-file-read'
import { parseJsonWithoutByteOrderMark } from '../../shared/text/byte-order-mark'
import { ANTIGRAVITY_SETTINGS_MAX_BYTES } from './antigravity-cli-settings'
import {
  AntigravityOAuthNetworkError,
  readAntigravityOAuthNetworkError
} from './antigravity-oauth-network-error'
import { agyAuthProbeConfigFingerprint } from './agy-non-google-auth'
import { antigravityTakesSystemPrompt } from '../acp/launch/acp-instructions'
import { listAntigravityProbeSessionsWithStartupRetry } from './antigravity-host-acp-auth-retry'
import { isScriptWrapperCommand } from './agy-launch-credential-authority'
import {
  antigravityHostAcpInvocationKey,
  clearAntigravityHostAcpVersions,
  readyAntigravityHostAcpVersion,
  setActiveAntigravityHostAcpInvocation,
  setLatestAntigravityHostAcpCheck
} from './antigravity-host-acp-version'

export { readyAntigravityHostAcpVersion, setActiveAntigravityHostAcpInvocation }

/** The oldest agy shown to run a chat on a home it is given (`--gemini-dir`) and to ignore an
 *  inherited GEMINI_API_KEY unless its own settings pick a key provider (checked on 1.5.5, 1.5.13
 *  and 1.5.16), so Topo passes the key through untouched. */
export const ANTIGRAVITY_HOST_ACP_MINIMUM_VERSION = '1.5.5'
/** agy keeps its sign-in and conversations here and ignores GEMINI_HOME, so this only pins the chat. */
const AGY_HOME_FOLDER = '.gemini'
/** Approves tools, not plans; the check launches with it, so a build without it stays managed. */
export const AGY_SKIP_PERMISSIONS_FLAG = '--dangerously-skip-permissions'
// agy.exe took 6-7s to list sessions while Topo started, and Windows has no managed fallback.
const PROBE_TIMEOUT_MS = process.platform === 'win32' ? 15_000 : 5_000
const RECHECK_MS = 5 * 60_000
const NETWORK_ERROR_RECHECK_MS = 30_000
const MAX_LOGIN_CHECKS = 32

export function isCompatibleAntigravityHostAcp(initialized: InitializeResponse): boolean {
  const capabilities = initialized.agentCapabilities
  const version = initialized.agentInfo?.version ?? ''
  return (
    initialized.agentInfo?.name === 'Antigravity ACP Server' &&
    isValidAppVersion(version) &&
    compareAppVersions(version, ANTIGRAVITY_HOST_ACP_MINIMUM_VERSION) >= 0 &&
    initialized.protocolVersion === 1 &&
    capabilities?.loadSession === true &&
    Boolean(capabilities.sessionCapabilities?.resume) &&
    // Readiness is checked by listing sessions.
    Boolean(capabilities.sessionCapabilities?.list) &&
    // A managed agent's identity rides the system prompt; without it Topo's own server runs.
    antigravityTakesSystemPrompt(initialized)
  )
}

/** The account home of chats pinned to the host's agy and its own sign-in. */
export function antigravityHostAccountHome(homePath: string): AgentSessionAccountHome {
  return { variable: 'GEMINI_HOME', path: join(homePath, AGY_HOME_FOLDER) }
}

/** The catalogs listed with the host's agy login: under `launchHome`, or each home Topo itself
 *  resolves it from. */
export function antigravityHostCatalogFingerprints(launchHome?: string): string[] {
  const homes = new Set(
    (launchHome ? [launchHome] : [homedir(), process.env.HOME, process.env.USERPROFILE]).filter(
      Boolean
    )
  )
  return [...homes].map((home) =>
    agentModelCatalogFingerprint({
      agent: 'antigravity',
      accountHome: antigravityHostAccountHome(home!),
      wslDistro: null
    })
  )
}

/** Managed chats pin `<userData>/antigravity-chat`, so only this folder name selects the host's agy. */
export function isAntigravityHostAccountHome(home: AgentSessionAccountHome): boolean {
  return (
    isLegacyAgentSessionAccountHome(home) &&
    home.variable === 'GEMINI_HOME' &&
    home.path.split(/[\\/]+/).findLast(Boolean) === AGY_HOME_FOLDER
  )
}

/** What `agy acp` answered: serving sessions, a compatible server asking to sign in, a binary
 *  that can't serve Topo's chats, or no answer (hung or crashed). */
export type AntigravityHostAcpAnswer = 'ready' | 'signedOut' | 'incompatible' | 'unanswered'
// Keyed by the binary's identity so an upgrade or reinstall is checked again.
type HostCheck = {
  invocationKey: string
  identity: string
  answer: Promise<AntigravityHostAcpAnswer>
  retryAt?: number
  version?: string
}
const loginChecks = new Map<string, HostCheck>()
const compatibilityChecks = new Map<string, HostCheck>()

class IncompatibleHostAcp extends Error {}

let answersRevision = 0
const answerListeners = new Set<() => void>()

function answersChanged(): void {
  answersRevision += 1
  answerListeners.forEach((listener) => listener())
}

/** After agy's login changes, the next check asks again instead of trusting the last answer. */
export function forgetAntigravityHostAcpChecks(): void {
  loginChecks.clear()
  clearAntigravityHostAcpVersions()
  answersChanged()
}

/** Rises when checks are forgotten or a recheck answers differently, so remembered choices retire. */
export function antigravityHostAcpChecksRevision(): number {
  return answersRevision
}

export function onAntigravityHostAcpAnswersChanged(listener: () => void): () => void {
  answerListeners.add(listener)
  return () => answerListeners.delete(listener)
}

type ProbeInput = Pick<
  AcpHostBackendInput,
  'command' | 'prefixArgs' | 'env' | 'envToDelete' | 'homePath' | 'stateDirectory'
> & {
  defaultEnv?: Readonly<Record<string, string>>
}

/** Readiness needs a session request; compatibility alone never reads the account's login. */
export async function checkAntigravityHostAcp(
  { command, prefixArgs = [], env, envToDelete, homePath, stateDirectory, defaultEnv }: ProbeInput,
  {
    sessions,
    start = true,
    includeUserGatewayConfig = true
  }: { sessions: boolean; start?: boolean; includeUserGatewayConfig?: boolean }
): Promise<AntigravityHostAcpAnswer> {
  const stats = await stat(command).catch(() => null)
  if (!stats?.isFile()) {
    return 'unanswered'
  }
  const identity = `${stats.size}:${stats.mtimeMs}`
  const mayWrap = prefixArgs.length > 0 || (await isScriptWrapperCommand(command, process.platform))
  const invocationKey = antigravityHostAcpInvocationKey(command, prefixArgs, defaultEnv)
  const childEnv = sessions ? resolveProviderChildEnv({ env, envToDelete }, process.env) : undefined
  const key = sessions
    ? `${invocationKey}\u0000${homePath}\u0000${includeUserGatewayConfig ? '1' : '0'}\u0000${await agyAuthProbeConfigFingerprint(homePath, childEnv!)}`
    : invocationKey
  const checks = sessions ? loginChecks : compatibilityChecks
  const cached = checks.get(key)
  if (
    cached?.identity === identity &&
    (cached.retryAt === undefined || Date.now() < cached.retryAt)
  ) {
    if (sessions) {
      setLatestAntigravityHostAcpCheck(invocationKey, cached)
    }
    return cached.answer
  }
  // Nobody is using Antigravity yet, so agy isn't started to answer.
  if (!start) {
    return 'unanswered'
  }
  let answered = false
  const check: HostCheck = {
    invocationKey,
    identity,
    retryAt: Date.now() + RECHECK_MS,
    // The probe's ACP client loads on first check, off the eager main bundle.
    answer: import('./antigravity-acp-runtime-probe')
      .then(({ initializeAntigravityAcp }) =>
        initializeAntigravityAcp(
          { command, env, envToDelete, args: [...prefixArgs, 'acp', AGY_SKIP_PERMISSIONS_FLAG] },
          PROBE_TIMEOUT_MS,
          {
            stateDirectory,
            sourceHome: sessions ? join(homePath, AGY_HOME_FOLDER) : undefined,
            includeUserGatewayConfig
          },
          async (connection, initialized, folder, launchContext) => {
            answered = true
            if (!isCompatibleAntigravityHostAcp(initialized)) {
              throw new IncompatibleHostAcp()
            }
            // A present keychain item does not prove agy can sign in silently; session requests
            // answer "Authentication required" until it has. Unlike session/new, listing writes no
            // conversation into agy's history.
            if (sessions) {
              await listAntigravityProbeSessionsWithStartupRetry(
                connection,
                folder,
                async () => {
                  if (!launchContext) {
                    return null
                  }
                  const network = await readAntigravityOAuthNetworkError({
                    args: launchContext.args,
                    cwd: folder,
                    env: childEnv!,
                    pid: connection.pid,
                    launchedAtMs: launchContext.launchedAtMs
                  })
                  return network ? new AntigravityOAuthNetworkError(network.detail) : null
                },
                launchContext?.signal
              )
            }
          }
        )
      )
      .then(
        (initialized): AntigravityHostAcpAnswer => {
          if (sessions) {
            check.version = initialized.agentInfo?.version
          } else if (!mayWrap) {
            // Compatibility changes only with the binary, whose identity keys this check.
            check.retryAt = undefined
          }
          return 'ready'
        },
        (error: unknown): AntigravityHostAcpAnswer => {
          if (error instanceof AntigravityOAuthNetworkError) {
            check.retryAt = Date.now() + NETWORK_ERROR_RECHECK_MS
            return 'unanswered'
          }
          if (error instanceof AcpAgentError && error.code === ACP_AUTH_REQUIRED_CODE) {
            return 'signedOut'
          }
          // An exit before initialize answers is a binary rejecting the launch flag, not a lapse.
          if (
            error instanceof IncompatibleHostAcp ||
            (!answered && error instanceof AcpConnectionClosedError)
          ) {
            if (!mayWrap) {
              check.retryAt = undefined
            }
            return 'incompatible'
          }
          return 'unanswered'
        }
      )
  }
  if (sessions && !checks.has(key) && checks.size >= MAX_LOGIN_CHECKS) {
    const oldest = checks.keys().next().value
    if (oldest !== undefined) {
      checks.delete(oldest)
    }
  }
  checks.set(key, check)
  if (sessions) {
    setLatestAntigravityHostAcpCheck(invocationKey, check)
  }
  // A first answer or a changed one retires choices made without it.
  const previous = cached?.answer ?? Promise.resolve(null)
  void Promise.all([previous, check.answer]).then(([before, after]) => {
    if (before !== after) {
      answersChanged()
    }
  })
  return check.answer
}

/** Whether agy's settings select an API-key model provider; host chats drop inherited keys. */
export async function agyUsesApiKey(homePath: string): Promise<boolean> {
  const text = await readFile(
    join(homePath, AGY_HOME_FOLDER, 'antigravity-cli', 'settings.json'),
    'utf8'
  ).catch(() => null)
  if (text === null) {
    return false
  }
  try {
    const settings: unknown = parseJsonWithoutByteOrderMark(text)
    return typeof settings === 'object' && settings !== null && 'modelProvider' in settings
      ? Boolean(settings.modelProvider)
      : false
  } catch {
    // Settings agy may read differently than JSON.parse could select a provider.
    return true
  }
}

/** Whether agy's own settings leave it on personal Google sign-in: no model provider and no other
 *  auth type. Settings JSON.parse can't read or exceeding the settings cap count as something else. */
export async function agySignsInWithPersonalGoogle(homePath: string): Promise<boolean> {
  const settingsPath = join(homePath, AGY_HOME_FOLDER, 'antigravity-cli', 'settings.json')
  const opened = await openLocalRegularFile(settingsPath).catch((error: NodeJS.ErrnoException) =>
    error.code === 'ENOENT' || error.code === 'ENOTDIR' ? null : undefined
  )
  // Missing: agy's defaults. Unreadable/non-regular: unknown, so not the same sign-in.
  if (opened === null || opened === undefined) {
    return opened === null
  }
  let text: string
  try {
    if (opened.stats.size > ANTIGRAVITY_SETTINGS_MAX_BYTES) {
      return false
    }
    const buffer = await readLocalFileBounded(
      opened.handle,
      ANTIGRAVITY_SETTINGS_MAX_BYTES,
      opened.stats.size
    )
    text = buffer.toString('utf8')
  } catch {
    return false
  } finally {
    await opened.handle.close().catch(() => undefined)
  }
  try {
    const settings: unknown = parseJsonWithoutByteOrderMark(text)
    if (typeof settings !== 'object' || settings === null) {
      return false
    }
    const provider = 'modelProvider' in settings ? settings.modelProvider : undefined
    const hasProvider =
      typeof provider === 'string' ? provider.trim().length > 0 : Boolean(provider)
    const auth = 'auth' in settings ? settings.auth : undefined
    const type = typeof auth === 'object' && auth !== null && 'type' in auth ? auth.type : undefined
    return !hasProvider && (auth === undefined || type === undefined || type === 'oauth-personal')
  } catch {
    return false
  }
}
