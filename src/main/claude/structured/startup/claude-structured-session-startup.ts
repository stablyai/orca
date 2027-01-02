import { isClaudeQueryClosed } from '../../sdk-transport/claude-agent-sdk-control-requests'
import { claudeStartFailure } from '../../sdk-transport/claude-startup-failure'
import {
  startupAcquisitionRefusal,
  providerExitObserved
} from '../../../native-chat/agent-session-wire/startup/structured-agent-session-failure-text'
// Initialize gates host open after process publication; settings enrichment runs independently.

import type { AgentSessionAccountKind } from '../../../../shared/agent-session/failures/agent-session-availability'
import type { StructuredAgentSessionProviderOpenResult } from '../../../native-chat/agent-session-wire/startup/structured-agent-session-provider-open-contract'
import type { ClaudeStreamJsonConnection } from '../../claude-stream-json-connection'
import { ClaudeSlashCommandCatalog } from '../../command-catalog/claude-slash-command-catalog'
import {
  claudeAuthDiagnostic,
  readClaudeCapabilities,
  readClaudeReportedPermissionMode,
  readClaudeModels,
  readClaudeOpenedPermissionMode,
  type ClaudeInitObservation,
  type ClaudeInitProof
} from './claude-structured-init-proof'
import {
  claudeStructuredSessionPublicationOptions,
  prepareClaudeStructuredSessionAcquisitionOptions,
  readClaudeStructuredSessionSettings
} from '../launch/claude-structured-session-acquisition-options'
import {
  claudeStructuredSessionOptionsFrom,
  observeClaudeSettingsApplied,
  readClaudeSettingsApplied,
  readClaudeFastModeFacts,
  observeClaudeSettingsEffort
} from '../launch/claude-structured-session-options'
import { claudeExecutionObservations } from '../turns/claude-structured-execution-observations'
import {
  claudeExitForReport,
  claudeStartupAnswerAfterExit
} from './claude-structured-session-startup-exit'
import {
  syncClaudeExternalAuth,
  verifyClaudeStartupAuth,
  type ClaudeExternalAuthSettingsSnapshot
} from './claude-external-auth'
import { claudeAccountOverrideNotice } from './claude-account-override-notice'
import { adoptClaudeStartupSchedules } from '../../child-work/claude-saved-schedules'
import { keptClaudeAgentRelay } from '../../relay/claude-kept-agent-connection'
import type { ClaudeSession } from '../claude-structured-session-state'
import {
  readClaudeSettingsAutoDisabled,
  readClaudeSettingsBypassDisabled
} from '../permissions/claude-full-access-refusal'
import { syncClaudeBackgroundCompaction } from '../launch/claude-background-compaction'
import type { StructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import type {
  ClaudeAuthDiagnostic,
  ClaudeStructuredSessionEvent
} from '../lifecycle/claude-structured-session-event'

export type ClaudeOpenFacts = Pick<StructuredAgentSessionProviderOpenResult, 'reportedOptions'>

export type ClaudeStartupReport = {
  type: 'options-reported'
} & ClaudeOpenFacts

export type ClaudeInitializeFacts = {
  init: ClaudeInitObservation | null
  initProof: ClaudeInitProof
  initialization: unknown
  settingsAuthSnapshot?: ClaudeExternalAuthSettingsSnapshot | null
  resumesTranscript: boolean
  requestTimeoutMs: number | undefined
}

export type ClaudeStartupFacts = ClaudeInitializeFacts & {
  settings: unknown
  prepared: ReturnType<typeof prepareClaudeStructuredSessionAcquisitionOptions>
}

export async function readClaudeStartupFacts(input: {
  connection: ClaudeStreamJsonConnection
  initProof: ClaudeInitProof
  sessionId: string
  providerSessionId: string
  resumesTranscript: boolean
  account?: AgentSessionAccountKind
  launchSendsCustomAuthHeader: boolean
  requestTimeoutMs: number | undefined
  emit: (event: ClaudeStructuredSessionEvent) => void
}): Promise<ClaudeInitializeFacts> {
  let settingsAuthSnapshot: ClaudeExternalAuthSettingsSnapshot | null | undefined
  const control = input.connection.initializationResult().then(async (result) => {
    settingsAuthSnapshot = await verifyClaudeStartupAuth({
      result,
      account: input.account,
      launchSendsCustomAuthHeader: input.launchSendsCustomAuthHeader,
      readSettings: () =>
        readClaudeStructuredSessionSettings(input.connection, input.requestTimeoutMs)
    })
    return result
  })
  const initialization = await Promise.race([
    control.catch(async (error: unknown) => {
      const exit = await claudeExitForReport(input.connection, error)
      let proof: unknown
      try {
        input.initProof.seen()
      } catch (proofError) {
        // A refusal, or what closed the query before Claude identified itself, is an answer.
        proof =
          startupAcquisitionRefusal(proofError) || isClaudeQueryClosed(error) ? proofError : null
      }
      throw claudeStartFailure([
        input.connection.startupFailure?.(),
        proof,
        (proof || providerExitObserved(exit)) && isClaudeQueryClosed(error) ? undefined : error,
        exit
      ])
    }),
    Promise.race([
      input.initProof.promise.then(() => new Promise<never>(() => {})),
      input.connection.exited?.then((error) => {
        throw error
      }) ?? new Promise<never>(() => {})
    ]).catch(async (error: unknown) => {
      if (startupAcquisitionRefusal(error) || !providerExitObserved(error)) {
        throw error
      }
      throw await claudeStartupAnswerAfterExit(input.connection, control, error)
    })
  ])
  if (input.connection.closed) {
    throw (
      input.connection.startupFailure?.() ??
      new Error('claude session closed before startup completed')
    )
  }
  input.emit({
    type: 'options',
    sessionId: input.sessionId,
    models: readClaudeModels(initialization)
  })
  return {
    init: input.initProof.seen(),
    initProof: input.initProof,
    initialization,
    ...(settingsAuthSnapshot !== undefined ? { settingsAuthSnapshot } : {}),
    resumesTranscript: input.resumesTranscript,
    requestTimeoutMs: input.requestTimeoutMs
  }
}

function applyClaudeInitializeFacts(session: ClaudeSession, facts: ClaudeInitializeFacts): void {
  const permission = facts.init ? readClaudeReportedPermissionMode(facts.init.message) : undefined
  if (permission !== undefined && session.reportedOptions.reportedPermissionMode === undefined) {
    session.reportedOptions.reportedPermissionMode = permission
  }
  const { init, initialization } = facts
  const opened = readClaudeOpenedPermissionMode(initialization)
  if (opened) {
    session.firstRootInit ??= { permissionMode: opened }
  }
  // Preserve a running model already reported by a turn's init frame.
  if (init?.model && session.reportedOptions.model === undefined) {
    session.reportedOptions.model = init.model
    session.reportedModelMutation = session.optionMutationSequence
  }
  const fastModeFacts = readClaudeFastModeFacts(initialization)
  if (session.fastModeState === undefined && fastModeFacts.state) {
    session.fastModeState = fastModeFacts.state
  }
  session.capabilities = readClaudeCapabilities(session.capabilities, initialization, init?.message)
  // Streamed catalog updates take precedence; a late initialize only respells and describes them.
  if (session.commands.commands === undefined) {
    session.commands = new ClaudeSlashCommandCatalog(init?.message, initialization)
  } else {
    session.commands.adoptInitialization(initialization)
  }
  syncClaudeExternalAuth(session, facts)
  session.events?.publish()
}

/** A later settings read cannot overwrite a newer option write. */
function applyClaudeSettingsFacts(
  session: ClaudeSession,
  facts: ClaudeStartupFacts,
  writtenSinceRead: boolean
): void {
  const { settings, prepared } = facts
  const published = claudeStructuredSessionPublicationOptions(prepared)
  if (!writtenSinceRead) {
    const applied = readClaudeSettingsApplied(settings)
    session.configuredDefaults = {
      ...(!session.options.has('model') && applied?.model ? { model: applied.model } : {}),
      ...(!session.options.has('effort') && applied?.effort ? { effort: applied.effort } : {})
    }
  }
  if (published.fastModePerSessionOptIn !== null) {
    session.fastModePerSessionOptIn = published.fastModePerSessionOptIn
  }
  if (writtenSinceRead) {
    session.events?.publish()
    return
  }
  observeClaudeSettingsApplied(session, settings)
  observeClaudeSettingsEffort(session, settings)
  const agrees = (key: string, reported: string): boolean =>
    !session.options.has(key) || session.options.get(key) === reported
  if (published.fastMode !== null) {
    session.reportedOptions.fastMode = published.fastMode
    if (agrees('fastMode', String(published.fastMode))) {
      session.confirmedOptions.add('fastMode')
    }
  }
  session.events?.publish()
}

/** Do not persist display-only effort: that would pin an unchosen default across later starts. */
function claudeStartedReportedOptions(
  session: ClaudeSession,
  catalog: unknown[]
): Pick<ClaudeOpenFacts, 'reportedOptions'> {
  const { current } = claudeStructuredSessionOptionsFrom(session, catalog)
  const { model: _projected, ...rest } = current
  const model = claudeExecutionObservations(session).model
  const observed = { ...rest, ...(model ? { model } : {}) }
  if (session.options.has('effort')) {
    return { reportedOptions: observed }
  }
  const { effort: _displayOnly, ...persisted } = observed
  return { reportedOptions: persisted }
}

export async function openClaudeSession(input: {
  session: ClaudeSession
  facts: Promise<ClaudeInitializeFacts>
  readSettings: () => Promise<unknown>
  isCurrent: () => boolean
  diagnose: (diagnostic: ClaudeAuthDiagnostic) => void
  onLateRefusal: (error: Error) => void
  report: (event: ClaudeStartupReport) => void
  backgroundCompaction?: () => boolean
  logger?: StructuredAgentSessionLogger
}): Promise<ClaudeOpenFacts> {
  const { session } = input
  const initialized = await input.facts
  if (!input.isCurrent()) {
    throw (
      session.connection.startupFailure?.() ??
      new Error('claude session closed before startup completed')
    )
  }
  // Facts can settle long before the host opens; a refusal in that gap had no listener yet.
  const refused = initialized.initProof.refusal()
  if (refused) {
    input.onLateRefusal(refused)
    throw refused
  }
  initialized.initProof.onRefusal = (error) => {
    if (input.isCurrent()) {
      input.onLateRefusal(error)
    }
  }
  if (!keptClaudeAgentRelay(session.connection)) {
    await adoptClaudeStartupSchedules({
      schedules: session.schedules,
      cwd: session.initialization.cwd,
      providerSessionId: session.providerSessionId,
      start: 'resumed',
      answer: initialized.initialization,
      isCurrent: input.isCurrent
    })
    if (!input.isCurrent()) {
      throw (
        session.connection.startupFailure?.() ??
        new Error('claude session closed before startup completed')
      )
    }
  }
  applyClaudeInitializeFacts(session, initialized)
  const result: ClaudeOpenFacts = {
    ...claudeStartedReportedOptions(session, readClaudeModels(initialized.initialization))
  }
  // A refused Full access chat's first send waits on this read to choose its mode.
  session.startupSettings = settleClaudeStartupSettings(input, initialized).catch(() => {})
  return result
}

async function settleClaudeStartupSettings(
  input: Parameters<typeof openClaudeSession>[0],
  initialized: ClaudeInitializeFacts
): Promise<void> {
  const { session } = input
  const sequence = session.optionMutationSequence
  const token = { pending: session.settingsObservation?.pending ?? false }
  session.settingsObservation = token
  const settings = await input.readSettings()
  // A process policy fact: a newer option write cannot make it stale, and a refusal Claude already
  // gave outranks a read that may predate it.
  if (input.isCurrent()) {
    session.bypassDisabled ??= readClaudeSettingsBypassDisabled(settings)
    session.autoDisabled ??= readClaudeSettingsAutoDisabled(settings)
    syncClaudeExternalAuth(session, initialized, settings)
    session.accountOverrideNotice = claudeAccountOverrideNotice(session, initialized, settings)
    void syncClaudeBackgroundCompaction({
      session,
      backgroundCompaction: input.backgroundCompaction,
      settings,
      timeoutMs: initialized.requestTimeoutMs,
      logger: input.logger
    })
  }
  if (!input.isCurrent() || token.pending || session.settingsObservation !== token) {
    return
  }
  let init: ClaudeInitObservation | null
  try {
    // Include proof received during the settings read; refusal already ends the session.
    init = initialized.initProof.seen()
  } catch {
    return
  }
  const facts: ClaudeStartupFacts = {
    ...initialized,
    init,
    settings,
    prepared: prepareClaudeStructuredSessionAcquisitionOptions({
      settings,
      initialization: initialized.initialization
    })
  }
  input.diagnose(
    claudeAuthDiagnostic(
      facts.initialization,
      facts.init,
      settings,
      session.connection.settingSources
    )
  )
  const writtenSinceRead = sequence !== session.optionMutationSequence
  applyClaudeSettingsFacts(session, facts, writtenSinceRead)
  input.report({
    type: 'options-reported',
    reportedOptions: claudeStartedReportedOptions(session, readClaudeModels(facts.initialization))
      .reportedOptions
  })
}
