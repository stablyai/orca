import type { LanguageNavigationServerQuery } from '../../shared/language-navigation/language-navigation-contract'
import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '../../shared/concurrency/abort-signal-reason'
import { LanguageServerSession, type LanguageServerQueryResult } from './language-server-session'
import { LanguageServerTimeoutError } from './lsp-stdio-connection'

export type LanguageNavigationProvider = {
  id: string
  command: string
  args: readonly string[]
  documents: Readonly<Record<string, string>>
  diagnostics?: boolean
  publishesDiagnostics?: boolean
  ownerProviderId?: string
  revision?: string
  verifyBeforeSpawn?: () => Promise<void>
}

export type LanguageNavigationServiceQuery = Omit<LanguageNavigationServerQuery, 'providerId'> & {
  clientId: string
  workspaceRoot: string
  provider: LanguageNavigationProvider
}

type SessionEntry = {
  clientId: string
  workspaceId: string
  providerId: string
  signature: string
  ready: Promise<LanguageServerSession>
  lifetime: AbortController
  queue: Promise<unknown>
  pending: number
  stale: boolean
  idleTimer?: ReturnType<typeof setTimeout>
}

const MAX_SESSIONS = 8
const IDLE_TIMEOUT_MS = 2 * 60 * 1_000

export class LanguageNavigationService {
  private readonly sessions = new Map<string, SessionEntry>()
  private readonly closing = new Set<Promise<void>>()
  private disposed = false

  query(
    input: LanguageNavigationServiceQuery,
    signal?: AbortSignal
  ): Promise<LanguageServerQueryResult> {
    throwIfSignalAborted(signal)
    if (this.disposed) {
      return Promise.reject(new Error('Language navigation is unavailable'))
    }
    const key = JSON.stringify([input.clientId, input.workspaceId, input.provider.id])
    const signature = JSON.stringify([
      input.workspaceRoot,
      input.provider.revision,
      input.provider.command,
      input.provider.args,
      input.provider.documents,
      input.provider.diagnostics,
      input.provider.publishesDiagnostics
    ])
    const session = this.getSession(key, signature, input)
    const combined = signal
      ? AbortSignal.any([session.lifetime.signal, signal])
      : session.lifetime.signal
    clearTimeout(session.idleTimer)
    session.pending++
    // Serialize full document snapshots with their query so two views can't mix draft versions.
    const result = session.queue.then(async () => {
      const server = await waitForPromiseWithSignal(session.ready, combined)
      if (session.stale) {
        throw new Error('Language server index is stale')
      }
      return server.query(input, combined)
    })
    session.queue = result.then(
      () => this.markQueryFinished(key, session),
      (error: unknown) => {
        if (error instanceof LanguageServerTimeoutError) {
          void this.closeEntry(key, session, false)
        }
        this.markQueryFinished(key, session)
      }
    )
    return waitForPromiseWithSignal(result, combined)
  }

  releaseClient(clientId: string): Promise<void> {
    return this.releaseWhere((session) => session.clientId === clientId)
  }

  releaseWorkspace(clientId: string, workspaceId: string, providerId?: string): Promise<void> {
    return this.releaseWhere(
      (session) =>
        session.clientId === clientId &&
        session.workspaceId === workspaceId &&
        (providerId === undefined || session.providerId === providerId)
    )
  }

  async dispose(): Promise<void> {
    this.disposed = true
    await this.releaseWhere(() => true)
    await Promise.all(this.closing)
  }

  private getSession(
    key: string,
    signature: string,
    input: LanguageNavigationServiceQuery
  ): SessionEntry {
    const previous = this.sessions.get(key)
    if (previous?.signature === signature && !previous.stale) {
      this.sessions.delete(key)
      this.sessions.set(key, previous)
      return previous
    }
    if (previous) {
      void this.closeEntry(key, previous)
    }
    if (this.sessions.size >= MAX_SESSIONS) {
      const oldestIdle = this.sessions.entries().find(([, entry]) => entry.pending === 0)
      if (!oldestIdle) {
        throw new Error('Language server session limit reached')
      }
      void this.closeEntry(...oldestIdle)
    }
    const lifetime = new AbortController()
    const entry: SessionEntry = {
      clientId: input.clientId,
      workspaceId: input.workspaceId,
      providerId: input.provider.ownerProviderId ?? input.provider.id,
      signature,
      ready: LanguageServerSession.start(
        input,
        lifetime.signal,
        (error) => {
          void this.closeEntry(key, entry, false, error)
        },
        () => {
          entry.stale = true
        }
      ),
      lifetime,
      queue: Promise.resolve(),
      pending: 0,
      stale: false
    }
    this.sessions.set(key, entry)
    void entry.ready.catch(() => {
      void this.closeEntry(key, entry, false)
    })
    return entry
  }

  private markQueryFinished(key: string, session: SessionEntry): void {
    session.pending--
    if (session.pending === 0 && this.sessions.get(key) === session) {
      session.idleTimer = setTimeout(() => void this.closeEntry(key, session), IDLE_TIMEOUT_MS)
      session.idleTimer.unref()
    }
  }

  private async releaseWhere(matches: (session: SessionEntry) => boolean): Promise<void> {
    const results: Promise<void>[] = []
    for (const [key, session] of this.sessions) {
      if (matches(session)) {
        results.push(this.closeEntry(key, session))
      }
    }
    await Promise.all(results)
  }

  private closeEntry(
    key: string,
    session: SessionEntry,
    graceful = true,
    reason?: Error
  ): Promise<void> {
    if (this.sessions.get(key) !== session) {
      return Promise.resolve()
    }
    this.sessions.delete(key)
    clearTimeout(session.idleTimer)
    session.lifetime.abort(reason)
    const close = session.ready
      .then((server) => server.close(graceful))
      .catch(() => undefined)
      .finally(() => this.closing.delete(close))
      .then(() => undefined)
    this.closing.add(close)
    return close
  }
}
