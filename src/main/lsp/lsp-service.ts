import type {
  LspCompletionResult,
  LspDocumentChange,
  LspDocumentContext,
  LspHover,
  LspLocation,
  LspReferenceRequestContext,
  LspRequestContext,
  LspServerStatus
} from '../../shared/lsp-types'
import { resolveLanguageServerCommand } from './language-server-registry'
import { LspDocumentTracker } from './lsp-document-tracker'
import {
  assertLocalHost,
  LspSessionPool,
  sessionKey,
  unsupportedHostReason,
  type LspServiceStats,
  type ManagedSession
} from './lsp-session-pool'

export type { LspServiceStats }

export class LspService {
  private readonly documents = new LspDocumentTracker()
  private readonly sessions = new LspSessionPool(this.documents)

  async getStatus(args: {
    worktreePath: string
    languageId: string
    connectionId?: string
    runtimeEnvironmentId?: string
  }): Promise<LspServerStatus> {
    const unsupported = unsupportedHostReason(args)
    if (unsupported) {
      return { state: 'unavailable', languageId: args.languageId, reason: unsupported }
    }
    const resolved = await resolveLanguageServerCommand(args.languageId)
    if (!resolved.ok) {
      return { state: 'unavailable', languageId: args.languageId, reason: resolved.reason }
    }
    const command = [resolved.command.command, ...resolved.command.args].join(' ')
    const startupFailure = this.sessions.getStartupFailure(
      resolved.command.command,
      args.worktreePath
    )
    if (startupFailure) {
      return {
        state: 'unavailable',
        languageId: args.languageId,
        command,
        reason: startupFailure.reason
      }
    }
    return {
      state: 'available',
      languageId: args.languageId,
      command
    }
  }

  async retryServer(args: {
    worktreePath: string
    languageId: string
    connectionId?: string
    runtimeEnvironmentId?: string
  }): Promise<void> {
    if (unsupportedHostReason(args)) {
      return
    }
    const resolved = await resolveLanguageServerCommand(args.languageId)
    if (resolved.ok) {
      this.sessions.clearStartupFailure(resolved.command.command, args.worktreePath)
    }
  }

  async openDocument(args: LspDocumentContext): Promise<LspServerStatus> {
    assertLocalHost(args)
    const key = sessionKey(args)
    const wasTracked = this.documents.has(key, args.filePath)
    const session = await this.sessions.getOrCreate(args)
    try {
      await (wasTracked
        ? session.session.changeDocument(args.filePath, args.content)
        : session.session.openDocument(args.filePath, args.languageId, args.content))
      this.documents.trackOpen(key, args)
    } catch (error) {
      if (session.session.isDisposed()) {
        await this.sessions.disposeBroken(session)
      }
      throw error
    }
    return {
      state: 'available',
      languageId: args.languageId
    }
  }

  async changeDocument(args: LspDocumentChange): Promise<void> {
    assertLocalHost(args)
    const key = sessionKey(args)
    const tracked = this.documents.updateContent(key, args)
    const existing = this.sessions.get(key)
    if (!existing) {
      if (tracked) {
        const recreated = await this.sessions.getOrCreate(tracked)
        await this.syncTrackedDocument(recreated, args.filePath)
      }
      return
    }
    this.sessions.cancelIdleDispose(existing)
    try {
      await existing.session.changeDocument(args.filePath, args.content)
    } catch (error) {
      if (!existing.session.isDisposed()) {
        throw error
      }
      await this.sessions.disposeBroken(existing)
      if (!tracked) {
        throw error
      }
      const recreated = await this.sessions.getOrCreate(tracked)
      try {
        await this.syncTrackedDocument(recreated, args.filePath)
      } catch (retryError) {
        if (recreated.session.isDisposed()) {
          await this.sessions.disposeBroken(recreated)
        }
        throw retryError
      }
    }
  }

  async closeDocument(args: Omit<LspDocumentChange, 'content'>): Promise<void> {
    assertLocalHost(args)
    const key = sessionKey(args)
    if (!this.documents.release(key, args)) {
      return
    }
    const existing = this.sessions.get(key)
    if (!existing) {
      return
    }
    try {
      await existing.session.closeDocument(args.filePath)
    } catch (error) {
      if (existing.session.isDisposed()) {
        await this.sessions.disposeBroken(existing)
      }
      throw error
    }
    if (existing.session.getOpenDocumentCount() === 0) {
      this.sessions.scheduleIdleDispose(existing)
    }
  }

  async completion(args: LspRequestContext): Promise<LspCompletionResult | null> {
    return this.runLocalRequest(args, (entry, content) =>
      entry.session.completion(args.filePath, args.position, content)
    )
  }

  async hover(args: LspRequestContext): Promise<LspHover | null> {
    return this.runLocalRequest(args, (entry, content) =>
      entry.session.hover(args.filePath, args.position, content)
    )
  }

  async definition(args: LspRequestContext): Promise<LspLocation[]> {
    return this.runLocalRequest(args, (entry, content) =>
      entry.session.definition(args.filePath, args.position, content)
    )
  }

  async references(args: LspReferenceRequestContext): Promise<LspLocation[]> {
    return this.runLocalRequest(args, (entry, content) =>
      entry.session.references(args.filePath, args.position, args.includeDeclaration, content)
    )
  }

  setWorkspaceRootAuthorizer(authorize: (worktreePath: string) => Promise<void>): void {
    this.sessions.setWorkspaceRootAuthorizer(authorize)
  }

  getStats(): LspServiceStats {
    return this.sessions.getStats()
  }

  async disposeAll(): Promise<void> {
    await this.sessions.disposeAll()
  }

  /** Recovery already replayed tracked text; never resend an edit whose last view has closed. */
  private async syncTrackedDocument(entry: ManagedSession, filePath: string): Promise<void> {
    const latest = this.documents.get(entry.key, filePath)
    if (latest) {
      await entry.session.changeDocument(filePath, latest.content)
    }
  }

  private async trackRequest<T>(entry: ManagedSession, run: () => Promise<T>): Promise<T> {
    this.sessions.beginRequest(entry)
    try {
      return await run()
    } finally {
      this.sessions.endRequest(entry)
    }
  }

  private async runLocalRequest<T>(
    args: LspRequestContext,
    request: (entry: ManagedSession, content: string | undefined) => Promise<T>
  ): Promise<T> {
    assertLocalHost(args)
    const sessionArgs: LspDocumentContext = {
      ...args,
      worktreeId: args.worktreeId,
      content: args.content ?? ''
    }
    const session = await this.sessions.getOrCreate(sessionArgs)
    try {
      return await this.trackRequest(session, () => request(session, args.content))
    } catch (error) {
      if (!session.session.isDisposed()) {
        throw error
      }
      await this.sessions.disposeBroken(session)
      const retried = await this.sessions.getOrCreate(sessionArgs)
      // The replacement replayed tracked text; the request's older snapshot would roll it back.
      const latest = this.documents.get(retried.key, args.filePath)
      try {
        return await this.trackRequest(retried, () =>
          request(retried, latest ? undefined : args.content)
        )
      } catch (retryError) {
        if (retried.session.isDisposed()) {
          await this.sessions.disposeBroken(retried)
        }
        throw retryError
      }
    }
  }
}

export const lspService = new LspService()
