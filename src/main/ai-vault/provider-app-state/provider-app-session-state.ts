import type {
  AiVaultListResult,
  AiVaultSession,
  AiVaultSessionProviderApp
} from '../../../shared/ai-vault/contracts/ai-vault-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { readClaudeDesktopSessionStates } from './claude-desktop-session-records'
import { codexHomeOfRollout, readCodexThreadStates } from './codex-thread-state'

export type ProviderAppStateReaders = {
  claude: () => Promise<Map<string, AiVaultSessionProviderApp>>
  codex: (
    codexHome: string,
    threadIds: readonly string[]
  ) => Promise<Map<string, AiVaultSessionProviderApp>>
}

const DEFAULT_READERS: ProviderAppStateReaders = {
  claude: () => readClaudeDesktopSessionStates(),
  codex: (codexHome, threadIds) => readCodexThreadStates(codexHome, threadIds)
}

/** Marks each row with its provider app's own record; read on every serve, since archiving touches no transcript. */
export async function withProviderAppStates(
  result: AiVaultListResult,
  readers: ProviderAppStateReaders = DEFAULT_READERS
): Promise<AiVaultListResult> {
  if (result.sessions.length === 0) {
    return result
  }
  const claudeStates = result.sessions.some((session) => session.agent === 'claude')
    ? await readers.claude().catch(() => new Map<string, AiVaultSessionProviderApp>())
    : new Map<string, AiVaultSessionProviderApp>()
  const codexStates = await readCodexStatesByHome(result.sessions, readers.codex)
  let changed = false
  const sessions = result.sessions.map((session) => {
    const appState =
      session.agent === 'claude'
        ? claudeStates.get(session.sessionId)
        : session.agent === 'codex'
          ? codexStates.get(session.filePath)
          : undefined
    // Headless runs never reach the provider's app, so they have no record to say so.
    const providerApp = session.launchedHeadless
      ? { automation: true, archived: appState?.archived ?? false }
      : appState
    const next = withProviderApp(session, providerApp)
    changed ||= next !== session
    return next
  })
  return changed ? { ...result, sessions } : result
}

async function readCodexStatesByHome(
  sessions: readonly Pick<AiVaultSession, 'agent' | 'sessionId' | 'filePath'>[],
  read: ProviderAppStateReaders['codex']
): Promise<Map<string, AiVaultSessionProviderApp>> {
  const byHome = new Map<string, Pick<AiVaultSession, 'agent' | 'sessionId' | 'filePath'>[]>()
  for (const session of sessions) {
    const home = session.agent === 'codex' ? codexHomeOfRollout(session.filePath) : null
    if (home) {
      const homeSessions = byHome.get(home)
      if (homeSessions) {
        homeSessions.push(session)
      } else {
        byHome.set(home, [session])
      }
    }
  }
  const byFilePath = new Map<string, AiVaultSessionProviderApp>()
  for (const [home, homeSessions] of byHome) {
    const states = await read(home, [
      ...new Set(homeSessions.map((session) => session.sessionId))
    ]).catch(() => new Map<string, AiVaultSessionProviderApp>())
    for (const session of homeSessions) {
      const state = states.get(session.sessionId)
      if (state) {
        byFilePath.set(session.filePath, state)
      }
    }
  }
  return byFilePath
}

function withProviderApp(
  session: AiVaultSession,
  providerApp: AiVaultSessionProviderApp | undefined
): AiVaultSession {
  const current = session.providerApp
  if (
    current?.automation === providerApp?.automation &&
    current?.archived === providerApp?.archived
  ) {
    return session
  }
  if (!providerApp) {
    const { providerApp: _dropped, ...rest } = session
    return rest
  }
  return { ...session, providerApp }
}

type ProviderAppSearchHit = {
  agent: string
  sessionId: string
  executionHostId?: string
  source: { filePath?: string }
  providerApp?: AiVaultSessionProviderApp
}

/** Search hits are found by text, not by the loaded history, so they get the same app records here. */
export async function withProviderAppStatesForHits<T extends ProviderAppSearchHit>(
  hits: readonly T[],
  readers: ProviderAppStateReaders = DEFAULT_READERS
): Promise<T[]> {
  const local = hits.filter(
    (hit) => !hit.executionHostId || hit.executionHostId === LOCAL_EXECUTION_HOST_ID
  )
  if (local.length === 0) {
    return [...hits]
  }
  const claudeStates = local.some((hit) => hit.agent === 'claude')
    ? await readers.claude().catch(() => new Map<string, AiVaultSessionProviderApp>())
    : new Map<string, AiVaultSessionProviderApp>()
  const codexRows = local.flatMap((hit) =>
    hit.agent === 'codex' && hit.source.filePath
      ? [{ agent: 'codex' as const, sessionId: hit.sessionId, filePath: hit.source.filePath }]
      : []
  )
  const codexStates = await readCodexStatesByHome(codexRows, readers.codex)
  return hits.map((hit) => {
    if (hit.executionHostId && hit.executionHostId !== LOCAL_EXECUTION_HOST_ID) {
      return hit
    }
    const state =
      hit.agent === 'claude'
        ? claudeStates.get(hit.sessionId)
        : hit.agent === 'codex' && hit.source.filePath
          ? codexStates.get(hit.source.filePath)
          : undefined
    return state ? { ...hit, providerApp: state } : hit
  })
}
