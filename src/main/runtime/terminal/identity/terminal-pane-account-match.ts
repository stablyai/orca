import { getPinnedClaudeAccountIdForPty } from '../../../claude-accounts/claude-pinned-pty-registry'
import { isEquivalentPaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import {
  forgetTerminalPaneAccount,
  peekTerminalPaneAccount,
  recordTerminalPaneAccount,
  type TerminalPaneAccountProvider,
  type TerminalPaneAccountRecord
} from '../../../pty/pane/terminal-pane-account-registry'

export type PersistedPaneAccountMatch =
  | { matched: true; accountId: string | null }
  | {
      matched: false
      hasRecord: boolean
      /** Only the conversation changed (/clear, /new); the recorded terminal is still the one running. */
      sameTerminal?: { accountId: string | null }
    }

/** Validates persisted pane identity against current provider, pane, incarnation, token, and session. */
export function matchTerminalPaneAccount(
  record: TerminalPaneAccountRecord | null | undefined,
  expected: {
    provider: TerminalPaneAccountProvider
    paneKey: string
    incarnationId: string | null | undefined
    launchTokenHash?: string | null
    sessionId?: string | null
  }
): PersistedPaneAccountMatch {
  if (!record || record.provider !== expected.provider) {
    return { matched: false, hasRecord: false }
  }
  const tokenMismatch =
    Boolean(record.launchTokenHash) &&
    Boolean(expected.launchTokenHash) &&
    record.launchTokenHash !== expected.launchTokenHash
  const sessionMismatch =
    Boolean(record.sessionId) &&
    Boolean(expected.sessionId) &&
    record.sessionId !== expected.sessionId
  if (
    !isEquivalentPaneKey(record.paneKey, expected.paneKey) ||
    !expected.incarnationId ||
    record.incarnationId !== expected.incarnationId ||
    tokenMismatch
  ) {
    return { matched: false, hasRecord: true }
  }
  if (sessionMismatch) {
    return { matched: false, hasRecord: true, sameTerminal: { accountId: record.accountId } }
  }
  return { matched: true, accountId: record.accountId }
}

export type PersistedPaneAccountOps = {
  match: (
    provider: TerminalPaneAccountProvider,
    pane: {
      paneKey: string
      pty: { ptyId: string; incarnationId?: string | null }
      session?: { id: string } | null
    }
  ) => PersistedPaneAccountMatch
  note: (
    provider: 'claude' | 'antigravity',
    ptyId: string,
    accountId: string | null | undefined,
    sessionId?: string | null
  ) => void
  forget: (ptyId: string) => void
}

export const isLocalLivePty = <
  T extends {
    connected?: boolean
    connectionId?: string | null
    isWsl?: boolean | null
    wslDistro?: string | null
  }
>(
  pty: T | undefined
): pty is T => Boolean(pty?.connected && pty.connectionId === null && !pty.isWsl && !pty.wslDistro)

export function createPersistedPaneAccountOps<T extends { incarnationId?: string | null }>(
  ptysById: ReadonlyMap<string, T>,
  paneOfPty: (pty: T | undefined) => { paneKey: string | null },
  hooks: { getHydratedLaunchTokenHashForPaneKey(paneKey: string): string | undefined }
): PersistedPaneAccountOps {
  return {
    match: (provider, pane) =>
      matchTerminalPaneAccount(peekTerminalPaneAccount(pane.pty.ptyId), {
        provider,
        paneKey: pane.paneKey,
        incarnationId: pane.pty.incarnationId,
        launchTokenHash: hooks.getHydratedLaunchTokenHashForPaneKey(pane.paneKey),
        sessionId: pane.session?.id
      }),
    note: (provider, ptyId, accountId, sessionId) => {
      if (accountId === undefined) {
        forgetTerminalPaneAccount(ptyId)
        return
      }
      const pty = ptysById.get(ptyId)
      const paneKey = paneOfPty(pty).paneKey
      if (!pty?.incarnationId || !paneKey) {
        return
      }
      const existing = peekTerminalPaneAccount(ptyId)
      const launchTokenHash =
        hooks.getHydratedLaunchTokenHashForPaneKey(paneKey) ??
        (existing?.provider === provider &&
        isEquivalentPaneKey(existing.paneKey, paneKey) &&
        existing.incarnationId === pty.incarnationId
          ? existing.launchTokenHash
          : undefined)
      recordTerminalPaneAccount(ptyId, {
        provider,
        paneKey,
        incarnationId: pty.incarnationId,
        accountId,
        launchTokenHash,
        sessionId: sessionId ?? undefined
      })
    },
    forget: (ptyId) => forgetTerminalPaneAccount(ptyId)
  }
}

export const isPinnedClaudePty = (pty: { ptyId: string } | undefined): boolean =>
  pty !== undefined && getPinnedClaudeAccountIdForPty(pty.ptyId) !== undefined
