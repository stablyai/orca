import {
  forgetTerminalPaneAccount,
  peekTerminalPaneAccount,
  recordTerminalPaneAccount,
  type TerminalPaneAccountProvider,
  type TerminalPaneAccountRecord
} from './terminal-pane-account-registry'

export type PersistedPaneAccountMatch =
  | { matched: true; accountId: string | null }
  | { matched: false; hasRecord: boolean }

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
  if (!record) {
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
    record.provider !== expected.provider ||
    record.paneKey !== expected.paneKey ||
    !expected.incarnationId ||
    record.incarnationId !== expected.incarnationId ||
    tokenMismatch ||
    sessionMismatch
  ) {
    return { matched: false, hasRecord: true }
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

export const liveTerminalSnapshotGuards = <
  T extends {
    connected?: boolean
    connectionId?: string | null
    isWsl?: boolean | null
    wslDistro?: string | null
  }
>(
  rt: {
    readonly ptysById: ReadonlyMap<string, T>
    getAgentStatusRowsForSessionId?(
      sessionId: string
    ): readonly { agentType?: string; providerSession?: { id?: string } | null; paneKey: string }[]
  },
  agent: 'claude' | 'antigravity'
) => ({
  ptyIds: function* (): Iterable<string> {
    for (const [ptyId, pty] of rt.ptysById) {
      if (isLocalLivePty(pty)) {
        yield ptyId
      }
    }
  },
  ...(rt.getAgentStatusRowsForSessionId
    ? {
        sessionRowPaneKeys: (sessionId: string): string[] =>
          rt.getAgentStatusRowsForSessionId!(sessionId)
            .filter((row) => row.agentType === agent && row.providerSession?.id === sessionId)
            .map((row) => row.paneKey)
      }
    : {})
})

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
      recordTerminalPaneAccount(ptyId, {
        provider,
        paneKey,
        incarnationId: pty.incarnationId,
        accountId,
        ...(sessionId ? { sessionId } : {})
      })
    },
    forget: (ptyId) => forgetTerminalPaneAccount(ptyId)
  }
}
