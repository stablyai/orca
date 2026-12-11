import { SHARED_BOT_HOST_ERRORS } from '../../../../src/shared/bots/shared-bot-hosts'
import type { Translate } from '../../i18n/mobile-i18n'
import { localizeGitHubTargetError } from '../../source-control/review/github-operations/github-target-invocation'
import { isLogicalClientCutoverError } from '../../transport/connection/logical-client-cutover-error'
import { RpcIncompatibleReplyError } from '../../transport/rpc/rpc-incompatible-reply-error'
import { RpcRefusedError } from '../../transport/rpc/rpc-refused-error'

export type LoadErrorDescription = {
  message: string
  /** Raw host or transport text, shown only behind a Details disclosure. */
  details: string | null
}

const TRANSPORT_FAILURE =
  /\bE(CONNRESET|CONNREFUSED|TIMEDOUT|PIPE|NOTFOUND|HOSTUNREACH)\b|socket|connection (closed|lost|reset)|timed out/i
// Stack frames, Node error tags, RPC codes and method names are not sentences a person can act on.
const RAW_TEXT =
  /\n|\bat \S+ \(|\(node:|\b[a-z]+_(error|not_found|failed)\b|\b[a-z]+\.[a-zA-Z]+ failed\b/
const INCOMPATIBLE_REPLY_PATTERN = /^The host sent a reply this app could not read \((.+)\)$/
const SHARED_AGENT_OFFLINE_PATTERN = /^(.+)’s computer is offline$/

/** Turns a load failure into one translated sentence, keeping raw text for Details. */
export function describeLoadError(error: unknown, t: Translate): LoadErrorDescription {
  const raw = (
    error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  ).trim()
  const generic = t('common.loadError.generic', 'Something went wrong. Try again.')
  if (!raw) {
    return { message: generic, details: null }
  }
  const incompatibleMatch =
    error instanceof RpcIncompatibleReplyError ? null : INCOMPATIBLE_REPLY_PATTERN.exec(raw)
  if (error instanceof RpcIncompatibleReplyError || incompatibleMatch) {
    const detail = error instanceof RpcIncompatibleReplyError ? error.method : incompatibleMatch![1]
    return {
      message: t(
        'transport.errors.incompatibleReply',
        'The host sent a reply this app could not read ({{detail}})',
        { detail }
      ),
      details: null
    }
  }
  if (isLogicalClientCutoverError(error) || raw === 'RPC interrupted by connection migration') {
    return {
      message: t('transport.errors.connectionMigration', 'RPC interrupted by connection migration'),
      details: null
    }
  }
  if (raw === 'Client closed') {
    return {
      message: t('transport.errors.clientClosed', 'Client closed'),
      details: null
    }
  }
  if (
    (error instanceof RpcRefusedError && error.code === SHARED_BOT_HOST_ERRORS.failed) ||
    raw === 'Not sent; try again.'
  ) {
    return {
      message: t('bots.sharedAgents.notSent', 'Not sent; try again.'),
      details: null
    }
  }
  if (!(error instanceof RpcRefusedError) || error.code === SHARED_BOT_HOST_ERRORS.offline) {
    const offlineMatch = SHARED_AGENT_OFFLINE_PATTERN.exec(raw)
    if (offlineMatch) {
      return {
        message: t('bots.sharedAgents.ownerOffline', '{{ownerName}}’s computer is offline', {
          ownerName: offlineMatch[1]
        }),
        details: null
      }
    }
  }
  const githubTargetError = localizeGitHubTargetError(raw, t)
  if (githubTargetError !== null) {
    return { message: githubTargetError, details: null }
  }
  if (TRANSPORT_FAILURE.test(raw)) {
    return {
      message: t('common.loadError.unreachable', "Couldn't reach the desktop. Try again."),
      details: raw
    }
  }
  if (RAW_TEXT.test(raw) || raw.length > 160) {
    return { message: generic, details: raw }
  }
  return { message: raw, details: null }
}
