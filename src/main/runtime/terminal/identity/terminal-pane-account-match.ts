import { writeHostSwitchState } from '../../../providers/accounts/host-account-mutation-queue'
import { nextAutomaticAccountSwitchState } from '../../../../shared/settings/host-owned-settings'
import { hostCooldownAccountKey } from '../../../providers/accounts/next-account-resolution'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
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

export function noteClaudeOffHostCooldown(
  store:
    | {
        getSettings(): Partial<Pick<GlobalSettings, 'accountCooldowns'>>
        updateSettings?(
          patch: Pick<GlobalSettings, 'accountCooldowns'>,
          options?: { notifyListeners?: boolean }
        ): void
      }
    | undefined,
  accountId: string | null,
  resetAt: number,
  now: number
): void {
  if (!store?.updateSettings) {
    return
  }
  const settings = store.getSettings()
  const key = hostCooldownAccountKey('claude', accountId)
  if ((settings.accountCooldowns?.claude?.[key] ?? 0) < resetAt) {
    const { accountCooldowns } = nextAutomaticAccountSwitchState(
      settings,
      'claude',
      key,
      resetAt,
      [],
      now
    )
    writeHostSwitchState(store, { accountCooldowns })
  }
}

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
