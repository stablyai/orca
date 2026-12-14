// Exportable Weixin diagnostics: states, transitions and counts only — no token, account id or text.
import type { WeixinIgnoreReason } from './weixin-addressing'
import type { WeixinPollerDiagnostics } from './weixin-poller'
import type { WeixinAccountCredential } from './weixin-credential-store'

export type WeixinDiagnosticsInput = {
  credential: WeixinAccountCredential | null
  poller: WeixinPollerDiagnostics | null
  replyProblem?: string | null
  pendingOwner?: boolean
  /** This account's refusals only, so one bot's counts never name another account's traffic. */
  ignores?: readonly { reason: WeixinIgnoreReason }[]
  orcaVersion: string
}

export type WeixinDiagnosticsBundle = {
  orcaVersion: string
  connector: 'weixin'
  account: {
    connected: boolean
    ownerConfirmed: boolean
    ownerPending: boolean
  }
  pollState: string
  lastError?: string
  replyProblem?: string
  transitions: WeixinPollerDiagnostics['transitions']
  apiErrors: WeixinPollerDiagnostics['apiErrors']
  ignoredCounts: Record<string, number>
}

export function buildWeixinDiagnosticsBundle(
  input: WeixinDiagnosticsInput
): WeixinDiagnosticsBundle {
  const ignoredCounts: Record<string, number> = {}
  for (const ignore of input.ignores ?? []) {
    ignoredCounts[ignore.reason] = (ignoredCounts[ignore.reason] ?? 0) + 1
  }
  return {
    orcaVersion: input.orcaVersion,
    connector: 'weixin',
    account: {
      connected: input.poller?.pollState === 'connected',
      ownerConfirmed: Boolean(input.credential?.ownerUserId),
      ownerPending: input.pendingOwner === true
    },
    pollState: input.poller?.pollState ?? 'disconnected',
    ...(input.poller?.lastError ? { lastError: input.poller.lastError } : {}),
    ...(input.replyProblem ? { replyProblem: input.replyProblem } : {}),
    transitions: input.poller?.transitions ?? [],
    apiErrors: input.poller?.apiErrors ?? [],
    ignoredCounts
  }
}
