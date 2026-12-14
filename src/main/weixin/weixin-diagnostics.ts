// Exportable Weixin diagnostics: states, transitions and counts only — no token, id or message text.
import type { WeixinIgnoreReason } from './weixin-addressing'
import type { WeixinPollerDiagnostics } from './weixin-poller'
import type { WeixinAccountCredential } from './weixin-credential-store'
import { diagnosticsJson } from '../connector-cloud/connector-diagnostics'

export type WeixinDiagnosticsInput = {
  ilinkBotId: string
  credential: WeixinAccountCredential | null
  poller: WeixinPollerDiagnostics | null
  replyProblem?: string | null
  ignores?: readonly { reason: WeixinIgnoreReason }[]
  orcaVersion: string
}

export type WeixinDiagnosticsBundle = {
  orcaVersion: string
  connector: 'weixin'
  account: {
    ilinkBotId: string
    connected: boolean
    ownerConfirmed: boolean
    baseHost: string | null
  }
  pollState: string
  lastError?: string
  replyProblem?: string
  transitions: WeixinPollerDiagnostics['transitions']
  apiErrors: WeixinPollerDiagnostics['apiErrors']
  ignoredCounts: Record<string, number>
}

function hostOf(baseUrl: string): string | null {
  try {
    return new URL(baseUrl).host
  } catch {
    return null
  }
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
      ilinkBotId: input.ilinkBotId,
      connected: input.poller?.pollState === 'connected',
      ownerConfirmed: Boolean(input.credential?.ownerUserId),
      baseHost: input.credential ? hostOf(input.credential.baseUrl) : null
    },
    pollState: input.poller?.pollState ?? 'disconnected',
    ...(input.poller?.lastError ? { lastError: input.poller.lastError } : {}),
    ...(input.replyProblem ? { replyProblem: input.replyProblem } : {}),
    transitions: input.poller?.transitions ?? [],
    apiErrors: input.poller?.apiErrors ?? [],
    ignoredCounts
  }
}

export function weixinDiagnosticsJson(bundle: WeixinDiagnosticsBundle) {
  return diagnosticsJson(bundle)
}
