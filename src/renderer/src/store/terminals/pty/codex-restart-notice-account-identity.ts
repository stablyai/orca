import type { AccountRestartAgent, CodexRestartNotice } from '../terminal-contracts'

/** One side of a Codex restart notice: the account's id when the caller knows
 *  it (`null` is the system default), plus the label shown in the prompt. */
export type CodexRestartNoticeAccount = {
  id?: string | null
  label: string
}

/** Prefer account IDs: distinct ChatGPT workspaces can share email labels, and roster failures collapse labels to a fallback. Compare labels only when neither caller has IDs or real account switches lose prompts. */
export function isSameCodexRestartNoticeAccount(
  a: CodexRestartNoticeAccount,
  b: CodexRestartNoticeAccount
): boolean {
  if (a.id !== undefined && b.id !== undefined) {
    return a.id === b.id
  }
  return a.label === b.label
}

export function applyCodexAccountChangeInvalidation(
  codexRestartNoticeByPtyId: Record<string, CodexRestartNotice>,
  pendingPaneAccountRestarts: Record<string, AccountRestartAgent>,
  args: {
    isLaneInScope: (laneKey: string) => boolean
    nextAccountId?: string | null
    nextAccountLabel: string
  }
): {
  codexRestartNoticeByPtyId: Record<string, CodexRestartNotice>
  pendingPaneAccountRestarts: Record<string, AccountRestartAgent>
} | null {
  const entries = Object.entries(codexRestartNoticeByPtyId)
  if (entries.length === 0) {
    return null
  }
  const target = { id: args.nextAccountId, label: args.nextAccountLabel }
  let changed = false
  const next = { ...codexRestartNoticeByPtyId }
  const nextPending = { ...pendingPaneAccountRestarts }

  for (const [ptyId, notice] of entries) {
    if (!notice.laneKey || !args.isLaneInScope(notice.laneKey)) {
      continue
    }
    if (
      isSameCodexRestartNoticeAccount(
        { id: notice.previousAccountId, label: notice.previousAccountLabel },
        target
      )
    ) {
      delete next[ptyId]
      if (nextPending[ptyId] === 'codex') {
        delete nextPending[ptyId]
      }
      changed = true
      continue
    }
    const pendingConsentMismatch =
      notice.restartRequested &&
      notice.restartConsent &&
      !isSameCodexRestartNoticeAccount(
        {
          id: notice.restartConsent.nextAccountId,
          label: notice.restartConsent.nextAccountLabel
        },
        target
      )
    const unansweredTargetMismatch =
      !notice.dismissed &&
      !notice.restartRequested &&
      !isSameCodexRestartNoticeAccount(
        { id: notice.nextAccountId, label: notice.nextAccountLabel },
        target
      )
    if (!pendingConsentMismatch && !unansweredTargetMismatch) {
      continue
    }
    if (pendingConsentMismatch && nextPending[ptyId] === 'codex') {
      delete nextPending[ptyId]
    }
    const {
      restartRequested: _restartRequested,
      restartConsent: _restartConsent,
      nextAccountId: _previousNextAccountId,
      ...kept
    } = notice
    next[ptyId] = {
      ...kept,
      nextAccountLabel: args.nextAccountLabel,
      ...(args.nextAccountId === undefined ? {} : { nextAccountId: args.nextAccountId })
    }
    changed = true
  }

  return changed
    ? { codexRestartNoticeByPtyId: next, pendingPaneAccountRestarts: nextPending }
    : null
}
