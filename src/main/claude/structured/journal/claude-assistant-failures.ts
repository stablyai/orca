import {
  agentSessionFailureFact,
  providerDiagnostic
} from '#shared/agent-session/failures/agent-session-failure'
import {
  agentSessionFailureWords,
  type AgentSessionFailureRowWords
} from '#shared/agent-session/failures/agent-session-failure-words'
import type { AgentSessionCliTooOld } from '#shared/agent-session/failures/agent-session-failure-details'
import type { AgentJournalItemIdentity } from '#shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalItemBody } from '#shared/agent-session/journal/agent-session-journal-types'
import { BoundedMap } from '#shared/collections/bounded-map'
import { claudeRecord, claudeText } from './claude-structured-item-translation'
import type { AgentSessionAccountKind } from '#shared/agent-session/failures/agent-session-availability'
import { isRootClaudeFrame } from '../turns/claude-turn-opening'
import {
  CLAUDE_NO_SUBSCRIPTION_ERROR,
  GENERIC_ASSISTANT_AUTH_TEXT,
  claudeAssistantText,
  claudeAuthFailureKind,
  claudeMessageHttpStatus,
  claudeResultErrorText,
  isClaudeApiErrorResult,
  isFirstPartySignInApiError
} from './claude-auth-error-classification'
import {
  askedModelLabel,
  savedModelLabel
} from '#shared/agent-session/options/model-catalog/model-id-label'
import { compareAppVersions } from '#shared/app-lifecycle/identity/app-version'
import type { AgentCliOwner } from '../../../agent-cli-update/agent-cli-own-install'
import { isAddedClaudeModel } from '../../model-catalog/claude-published-models'
import { track } from '../../../telemetry/client'
import { HEALTH_SAMPLE_RATE } from '../../../telemetry/event-sampling'
import {
  claudeGatewayModelRefusal,
  claudeModelSwitchRefusal
} from './claude-gateway-model-unavailable'

/** Claude refreshes a rejected login before its second attempt, and on a dead login it gives up
 *  itself after that attempt (`authentication_failed`, about 2 s). A 401 still retried at a
 *  third attempt is the blind retry loop, which never clears. */
const CLAUDE_BLIND_AUTH_RETRY_ATTEMPT = 3

/** A root api_retry for a credential no retry will fix: a 403 denial, or a first-party 401 past
 *  Claude's OAuth refresh. Custom-endpoint/external-auth 401s are not interrupted so transient
 *  gateway errors can recover and permanent ones surface their upstream response body. */
export function claudeAuthRetryStatus(
  message: Record<string, unknown>,
  options?: { externalAuth?: boolean }
): 401 | 403 | null {
  if (message.type !== 'system' || message.subtype !== 'api_retry' || !isRootClaudeFrame(message)) {
    return null
  }
  if (message.error_status === 403) {
    return 403
  }
  if (options?.externalAuth) {
    return null
  }
  const attempt = typeof message.attempt === 'number' ? message.attempt : 0
  return message.error_status === 401 && attempt >= CLAUDE_BLIND_AUTH_RETRY_ATTEMPT ? 401 : null
}

/** Claude's answer for a model that needs a newer Claude Code; older ones label it `unknown`.
 *  Only as the whole answer's start: the same words can be quoted in another refusal. */
const CLI_TOO_OLD =
  /^\s*(?:API Error: 400 )?Claude Code \S+ does not support this model; version (\d+\.\d+\.\d+) or newer is required\b/

type ClaudeFailureRow = AgentSessionFailureRowWords & { kind: 'status'; tone: 'error' }

/** Associates the assistant's typed error with its duplicate result, never with error text. */
export class ClaudeAssistantFailures {
  private readonly shown = new BoundedMap<string, string | null>({ maxEntries: 128 })
  /** The turn a credential retry failed, and its row; another turn never reads it. */
  private authFailure: {
    turnId: string
    status: 401 | 403
    detailText: string
    row: ClaudeFailureRow
    shown: boolean
  } | null = null
  private rootAuthFailure: {
    turnId: string
    identity: AgentJournalItemIdentity
    kind: 'notSignedIn' | 'providerResponseFailed'
    text: string
    noSubscription: boolean
  } | null = null
  private readonly confirmedSignInRows = new WeakSet<object>()
  private initExternalAuth = false
  private initModel: string | null = null
  constructor(
    private readonly account?: () => AgentSessionAccountKind | undefined,
    private readonly model?: () => string | undefined,
    private readonly externalAuth?: () => boolean,
    private readonly runningCli?: () => { owner: AgentCliOwner; version: string | null }
  ) {}

  private isExternalAuth(): boolean {
    return this.externalAuth?.() === true || this.initExternalAuth
  }

  get usesExternalAuth(): boolean {
    return this.isExternalAuth()
  }

  /** Record external API-key sources reported on live root system/init. */
  observe(message: Record<string, unknown>): void {
    if (message.type === 'system' && message.subtype === 'init' && isRootClaudeFrame(message)) {
      this.initModel = claudeText(message.model)
      const apiKeySource = claudeText(message.apiKeySource)
      this.initExternalAuth =
        apiKeySource === 'ANTHROPIC_API_KEY' || apiKeySource === 'apiKeyHelper'
    }
  }

  assistant(message: Record<string, unknown>, turnId: string | null) {
    const notice = this.notice(message)
    // Claude ended this turn on its own credential error first: keep the retry's status verdict
    // (a 403 is also labelled authentication_failed) while preserving the upstream error body.
    const pending =
      notice &&
      isRootClaudeFrame(message) &&
      message.error === 'authentication_failed' &&
      turnId !== null &&
      this.authFailure?.turnId === turnId
        ? this.authFailure
        : null
    let row = notice
    if (pending) {
      pending.shown = true
      const text = claudeAssistantText(message).trim()
      const kind = this.retryAuthKind(message, pending.status, text)
      row = this.failureRow(kind, providerDiagnostic(text || pending.detailText, 'person'))
      if (kind === 'notSignedIn' && isFirstPartySignInApiError(message)) {
        this.confirmedSignInRows.add(row)
      }
    }
    if (row) {
      this.shown.set(this.scopeKey(message), claudeText(message.user_message_uuid))
    } else if (message.type === 'user' || message.type === 'assistant') {
      this.shown.delete(this.scopeKey(message))
    }
    return row
  }

  noteRootWritten(
    turnId: string | null,
    identity: AgentJournalItemIdentity,
    row: {
      kind: string
      failure?: { kind?: string; detail?: { text?: string }; noSubscription?: boolean }
    }
  ): void {
    const kind = row.kind === 'status' ? row.failure?.kind : undefined
    if (
      turnId !== null &&
      (kind === 'notSignedIn' || kind === 'providerResponseFailed') &&
      !this.confirmedSignInRows.has(row)
    ) {
      this.rootAuthFailure = {
        turnId,
        identity,
        kind,
        text: row.failure?.detail?.text ?? '',
        noSubscription: row.failure?.noSubscription === true
      }
    } else if (this.rootAuthFailure?.turnId === turnId) {
      this.rootAuthFailure = null
    }
  }

  clearRootAuthFailure(turnId: string | null): void {
    if (turnId === null || this.rootAuthFailure?.turnId === turnId) {
      this.rootAuthFailure = null
    }
  }

  /** Reclassify a root `notSignedIn` row or enrich a generic root auth row from the error result. */
  reclassifyFromResult(
    message: Record<string, unknown>,
    turnId: string | null
  ): { identity: AgentJournalItemIdentity; row: ClaudeFailureRow } | null {
    const written = this.rootAuthFailure
    this.rootAuthFailure = null
    if (turnId === null || written?.turnId !== turnId || !isClaudeApiErrorResult(message)) {
      return null
    }
    const resultText = claudeResultErrorText(message)
    const text = resultText || written.text.trim()
    const nextKind =
      written.kind === 'providerResponseFailed'
        ? 'providerResponseFailed'
        : claudeAuthFailureKind(message, text, this.isExternalAuth())
    if (written.kind === 'notSignedIn' && nextKind === 'providerResponseFailed') {
      const status = claudeMessageHttpStatus(message, text)
      return {
        identity: written.identity,
        row: this.failureRow(
          'providerResponseFailed',
          providerDiagnostic(text || (status !== null ? `HTTP ${status}` : ''), 'person')
        )
      }
    }
    if (
      resultText &&
      resultText !== written.text &&
      (!written.text.trim() || GENERIC_ASSISTANT_AUTH_TEXT.test(written.text.trim()))
    ) {
      return {
        identity: written.identity,
        row: this.failureRow(nextKind, providerDiagnostic(resultText, 'person'), {
          noSubscription: written.noSubscription
        })
      }
    }
    return null
  }

  /** Keep a hidden command notice only when it is modelUnavailable or a confirmed first-party sign-in failure. */
  commandNotice(
    notice: AgentJournalItemBody | null,
    message: Record<string, unknown>
  ): AgentJournalItemBody | null {
    if (!notice || notice.kind !== 'status' || !('failure' in notice) || !notice.failure) {
      return notice
    }
    if (notice.failure.kind === 'providerResponseFailed') {
      return null
    }
    if (notice.failure.kind === 'notSignedIn' && !this.confirmedSignInRows.has(notice)) {
      const text = claudeResultErrorText(message) || (notice.failure.detail?.text ?? '').trim()
      if (claudeAuthFailureKind(message, text, this.isExternalAuth()) !== 'notSignedIn') {
        return null
      }
    }
    return notice
  }

  /** Classify without recording it as shown; a caller that keeps the row must write it. */
  notice(message: Record<string, unknown>) {
    if (message.type !== 'assistant') {
      return null
    }
    if ((message.parent_tool_use_id ?? null) === null) {
      const refusal = claudeGatewayModelRefusal(message)
      if (message.error === 'model_not_found' || refusal) {
        const model = refusal?.model ?? this.model?.()
        if (
          model &&
          !refusal &&
          !this.isExternalAuth() &&
          isAddedClaudeModel(model, this.runningCli?.().version ?? null)
        ) {
          track('claude_added_model_refused', { sample_rate: HEALTH_SAMPLE_RATE })
        }
        const row = this.failureRow(
          'modelUnavailable',
          providerDiagnostic(model ? savedModelLabel('claude', model) : 'this model', 'log')
        )
        return refusal ? { ...row, providerFrame: refusal.providerFrame } : row
      }
      // The text last: every ordinary reply passes here.
      const minVersion =
        (message.error === 'invalid_request' || message.error === 'unknown') &&
        (claudeMessageHttpStatus(message, '') ?? 400) === 400 &&
        claudeRecord(message.message)?.model === '<synthetic>'
          ? CLI_TOO_OLD.exec(claudeAssistantText(message))?.[1]
          : undefined
      const tooOld = minVersion ? this.cliTooOld(minVersion) : null
      if (tooOld) {
        return this.failureRow('modelUnavailable', undefined, { cliTooOld: tooOld })
      }
    }
    if (message.error === CLAUDE_NO_SUBSCRIPTION_ERROR && !this.isExternalAuth()) {
      const detail = providerDiagnostic(claudeAssistantText(message), 'person')
      return this.failureRow('providerResponseFailed', detail, { noSubscription: true })
    }
    if (message.error !== 'authentication_failed') {
      return null
    }
    const text = claudeAssistantText(message)
    const kind = claudeAuthFailureKind(message, text, this.isExternalAuth())
    const row = this.failureRow(kind, providerDiagnostic(text, 'person'))
    if (kind === 'notSignedIn' && isFirstPartySignInApiError(message)) {
      this.confirmedSignInRows.add(row)
    }
    return row
  }

  /** Record a turn's first credential retry; its result ends the turn with this failure. */
  /** `turnId` is the open ordinary turn; a command turn reads its failure from Claude's notice. */
  authRetry(message: Record<string, unknown>, turnId: string | null): void {
    if (message.type !== 'system' || message.subtype !== 'api_retry' || turnId === null) {
      return
    }
    const externalAuth = this.isExternalAuth()
    const status = claudeAuthRetryStatus(message, { externalAuth })
    if (status === null) {
      return
    }
    const detailText = claudeText(message.error)?.trim() || `HTTP ${status}`
    const detail = providerDiagnostic(detailText, 'person')
    if (this.authFailure?.turnId !== turnId) {
      this.authFailure = {
        turnId,
        status,
        detailText,
        shown: false,
        // A 403 or external-auth failure is not a first-party sign-out.
        row: this.failureRow(
          status === 401 && !externalAuth ? 'notSignedIn' : 'providerResponseFailed',
          detail
        )
      }
    }
  }

  /** The failure an auth retry left for the result that ends its turn, read once; `shown` when
   *  Claude's own notice already wrote its row. Enriches from error text on the result when present. */
  takeAuthFailure(
    turnId: string | null,
    message?: Record<string, unknown>
  ): { row: ClaudeFailureRow; shown: boolean } | null {
    const failure = this.authFailure
    this.authFailure = null
    if (turnId === null || failure?.turnId !== turnId) {
      return null
    }
    if (failure.shown || !message || !isClaudeApiErrorResult(message)) {
      return failure
    }
    const resultText = claudeResultErrorText(message)
    if (!resultText) {
      return failure
    }
    const kind = this.retryAuthKind(message, failure.status, resultText)
    return {
      shown: false,
      row: this.failureRow(kind, providerDiagnostic(resultText, 'person'))
    }
  }

  private retryAuthKind(
    message: Record<string, unknown>,
    status: 401 | 403,
    text: string
  ): 'notSignedIn' | 'providerResponseFailed' {
    if (isFirstPartySignInApiError(message)) {
      return 'notSignedIn'
    }
    return status !== 401
      ? 'providerResponseFailed'
      : claudeAuthFailureKind(message, text, this.isExternalAuth())
  }

  refusedModel(text: string, model: string) {
    const words = text.replace(/^API error: 400 (?:\{.*?"message":\s*")?/, '')
    const minimum = CLI_TOO_OLD.exec(words)?.[1]
    const cliTooOld = minimum && this.cliTooOld(minimum, model)
    if (cliTooOld) {
      return agentSessionFailureFact('modelUnavailable', { cliTooOld, account: this.account?.() })
    }
    const refusal = claudeModelSwitchRefusal(text)
    return refusal
      ? agentSessionFailureFact('modelUnavailable', {
          account: this.account?.(),
          // The pick can be an alias such as `opus`; the refusal names what it stands for.
          detail: providerDiagnostic(savedModelLabel('claude', refusal.model ?? model), 'log'),
          modelConfirmedGone: true
        })
      : undefined
  }

  private cliTooOld(minVersion: string, picked?: string): AgentSessionCliTooOld | null {
    const cli = this.runningCli?.()
    const own = cli?.owner === 'own'
    // A gateway can hide the real version; an update would not help then.
    if (own && cli.version && compareAppVersions(cli.version, minVersion) >= 0) {
      return null
    }
    // Claude's own name for the model it ran: a pick can be an alias such as `opus`.
    const model = picked ?? this.initModel ?? this.model?.()
    return {
      model: askedModelLabel('claude', model) || 'this model',
      ...(own ? { agent: 'claude' as const, minVersion, cliVersion: cli.version ?? undefined } : {})
    }
  }

  private failureRow(
    kind: 'modelUnavailable' | 'notSignedIn' | 'providerResponseFailed',
    detail: ReturnType<typeof providerDiagnostic>,
    {
      cliTooOld,
      noSubscription
    }: { cliTooOld?: AgentSessionCliTooOld; noSubscription?: boolean } = {}
  ): ClaudeFailureRow {
    const fact = agentSessionFailureFact(kind, {
      account: this.account?.(),
      detail,
      // Claude's model_not_found, or the gateway's own refusal, gives this kind.
      ...(cliTooOld
        ? { cliTooOld }
        : kind === 'modelUnavailable'
          ? { modelConfirmedGone: true as const }
          : {}),
      ...(noSubscription ? { noSubscription: true as const } : {})
    })
    const context = { agentName: 'Claude', provider: 'claude', surface: 'row' } as const
    return { kind: 'status', tone: 'error', ...agentSessionFailureWords(fact, context) }
  }

  resultAlreadyShown(message: Record<string, unknown>): boolean {
    const key = this.scopeKey(message)
    const shownUuid = this.shown.get(key)
    if (shownUuid === undefined) {
      return false
    }
    this.shown.delete(key)
    const resultUuids = Array.isArray(message.user_message_uuids)
      ? message.user_message_uuids.filter(
          (uuid): uuid is string => typeof uuid === 'string' && uuid.length > 0
        )
      : []
    const resultUuid = claudeText(message.user_message_uuid)
    if (resultUuid) {
      resultUuids.push(resultUuid)
    }
    return (
      message.is_error === true &&
      (!shownUuid || resultUuids.length === 0 || resultUuids.includes(shownUuid))
    )
  }

  private scopeKey(message: Record<string, unknown>): string {
    return JSON.stringify([message.session_id, message.parent_tool_use_id ?? null])
  }
}
