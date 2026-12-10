import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { readCodexAuthIdentity } from '../../../codex-accounts/credentials/codex-auth-identity'
import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'
import type { CodexSession, CodexStructuredLaunch } from './codex-structured-session-state'

const ACCOUNT_READ_TIMEOUT_MS = 1_500

export function codexExternalLoginCheck({
  account,
  launch,
  connection,
  processStartedAt
}: {
  account: CodexSession['account']
  launch: CodexStructuredLaunch
  connection: CodexAppServerConnection
  processStartedAt: number | null
}): (() => Promise<boolean>) | undefined {
  return account === 'system' &&
    !launch.customCommand &&
    !launch.ephemeral &&
    launch.codexHome &&
    processStartedAt !== null
    ? codexExternalLoginChanged(connection, launch.codexHome, processStartedAt)
    : undefined
}

export async function codexSessionLaunchOutgrown(
  session: CodexSession | undefined,
  toolsOutdated: boolean,
  owesWork: () => Promise<boolean>
): Promise<boolean | 'pending' | undefined> {
  if (!session || session.ended) {
    return undefined
  }
  const changedLogin = (await session.externalLoginChanged?.()) === true
  const checkReplay = session.connection.relay?.launchOutgrown
  if (checkReplay) {
    return checkReplay(toolsOutdated, owesWork, changedLogin)
  }
  return changedLogin && !(await owesWork()) ? true : undefined
}

/** A dedicated app-server can keep its old ChatGPT login even after Orca reattaches it. */
export function codexExternalLoginChanged(
  connection: Pick<CodexAppServerConnection, 'request'>,
  home: string,
  startedAt: number
): () => Promise<boolean> {
  const authPath = join(home, 'auth.json')
  let checked: { revision: string; result: Promise<boolean> } | undefined
  return async () => {
    try {
      const file = await stat(authPath)
      if (!file.isFile() || Math.max(file.mtimeMs, file.ctimeMs) <= startedAt) {
        return false
      }
      const revision = `${file.mtimeMs}:${file.ctimeMs}:${file.size}`
      const current =
        checked?.revision === revision
          ? checked
          : { revision, result: compareCodexLogin(connection, authPath) }
      checked = current
      return await current.result.catch(() => {
        if (checked === current) {
          checked = undefined
        }
        return false
      })
    } catch {
      return false
    }
  }
}

async function compareCodexLogin(
  connection: Pick<CodexAppServerConnection, 'request'>,
  authPath: string
): Promise<boolean> {
  const identity = readCodexAuthIdentity(await readFile(authPath, 'utf8'))
  if (!identity?.email && !identity?.providerAccountId) {
    return false
  }
  const reply = await connection.request(
    'account/read',
    { refreshToken: false },
    { timeoutMs: ACCOUNT_READ_TIMEOUT_MS }
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: account/read owns the response envelope; the identity fields are checked below.
  const live = reply as {
    account?: { type?: unknown; email?: unknown }
    workspaceRouting?: { chatgptAccountId?: unknown }
  } | null
  if (live?.account?.type !== 'chatgpt') {
    return false
  }
  const liveEmail = live.account.email
  const liveAccount = live.workspaceRouting?.chatgptAccountId
  return Boolean(
    (identity.email &&
      typeof liveEmail === 'string' &&
      liveEmail.trim() &&
      identity.email.toLowerCase() !== liveEmail.trim().toLowerCase()) ||
    (identity.providerAccountId &&
      typeof liveAccount === 'string' &&
      liveAccount.trim() &&
      identity.providerAccountId !== liveAccount.trim())
  )
}
