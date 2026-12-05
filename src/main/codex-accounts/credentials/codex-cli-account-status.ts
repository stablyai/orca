import type { CodexSystemDefaultIdentity } from '../../../shared/agent-accounts/managed-account-types'
import { runCodexAppServerSession } from '../../codex/app-server/codex-app-server-session'
import { CODEX_SHORT_LIVED_PROBE_APP_SERVER_ARGS } from '../../codex-cli/codex-read-only-app-server-args'
import { resolveCodexCommandAsync } from '../../codex-cli/command'
import { resolveHiddenProbeCwdAsync } from '../../lib/hidden-probe-cwd'

const ACCOUNT_STATUS_TTL_MS = 30_000
const ACCOUNT_READ_TIMEOUT_MS = 15_000

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function optionalString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null
}

/** Maps Codex's `account/read` reply; null when the reply has no account envelope. */
export function parseCodexAccountReadResponse(
  response: unknown
): CodexSystemDefaultIdentity | null {
  if (!isRecord(response) || !('account' in response)) {
    return null
  }
  const signedOut = { email: null, providerAccountId: null, workspaceLabel: null }
  const { account } = response
  if (account === null) {
    // A provider that needs no OpenAI login authenticates on its own, as the auth.json path reports.
    return response.requiresOpenaiAuth === false
      ? { hasAuth: false, authKind: 'api-key', ...signedOut }
      : { hasAuth: false, authKind: 'none', ...signedOut }
  }
  if (!isRecord(account) || typeof account.type !== 'string') {
    return null
  }
  if (account.type !== 'chatgpt') {
    return { hasAuth: true, authKind: 'api-key', ...signedOut }
  }
  return {
    hasAuth: true,
    authKind: 'oauth',
    email: optionalString(account.email),
    providerAccountId: null,
    workspaceLabel: optionalString(account.workspaceName)
  }
}

async function readSystemCodexAccount(): Promise<unknown> {
  const [command, cwd] = await Promise.all([
    resolveCodexCommandAsync(),
    resolveHiddenProbeCwdAsync()
  ])
  return runCodexAppServerSession(
    {
      command,
      args: [...CODEX_SHORT_LIVED_PROBE_APP_SERVER_ARGS],
      cwd,
      cliPath: command,
      // The system default is the real ~/.codex, whatever CODEX_HOME Orca itself inherited.
      envToDelete: ['CODEX_HOME'],
      timeoutMs: ACCOUNT_READ_TIMEOUT_MS,
      treeKillOnFinish: true
    },
    (rpc) => rpc.request('account/read', { refreshToken: false })
  )
}

/**
 * Asks Codex for the ~/.codex sign-in when it may live in the OS credential store, which Orca
 * never reads itself. Replies are cached so account lists do not start a process each time.
 */
export function createCodexCliAccountStatusReader(
  readAccount: () => Promise<unknown> = readSystemCodexAccount,
  now: () => number = Date.now
): () => Promise<CodexSystemDefaultIdentity | null> {
  let lastKnown: CodexSystemDefaultIdentity | null = null
  let checkedAt: number | null = null
  let inFlight: Promise<CodexSystemDefaultIdentity | null> | null = null
  return () => {
    if (checkedAt !== null && now() - checkedAt < ACCOUNT_STATUS_TTL_MS) {
      return Promise.resolve(lastKnown)
    }
    inFlight ??= readAccount()
      .then(parseCodexAccountReadResponse, () => null)
      .then((identity) => {
        // A failed read keeps the last answer instead of flipping the account to signed out.
        lastKnown = identity ?? lastKnown
        checkedAt = now()
        return lastKnown
      })
      .finally(() => {
        inFlight = null
      })
    return inFlight
  }
}
