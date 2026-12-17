// Install lazily after Electron finalizes the profile path; runtimes without structured requests need no store. Journal-open failures install a refusal.

import { stopPRWatchRuntime, withPRWatchRecovery } from '../lifecycle/pr-watch-runtime'
import { isHostShuttingDown } from '../../../startup/quit/host-shutdown-state'
import type { AgentSessionResumeTrigger } from '../../../../shared/agent-session/lifecycle/resume/agent-session-resume-marker'
import {
  assertInstalling,
  structuredAgentSessionTeardownTrigger,
  tearDownRuntime,
  throwTeardownFailures,
  type InstalledRuntime
} from './structured-agent-session-runtime-teardown'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import * as storeSlot from '../records/agent-session-record-store-slot'
import { agentModelCatalogStore } from '../../../native-chat/agent-model-catalog/agent-model-catalog-store'
import {
  neverThrowingStructuredAgentSessionLogger,
  type StructuredAgentSessionLogger
} from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import {
  drainLegacyNativeChatVisualsMigrations,
  migrateLegacyNativeChatVisualsFolders
} from '../../../native-chat/conversation-files/native-chat-scratch-folder-migration'

import type { StructuredAgentSessionRuntimeDeps } from './structured-agent-session-runtime-contract'
import { awakeNow } from '../../../power/awake-clock'
import { AwakeDeadlineError, withinAwakeDeadline } from '../../../power/awake-deadline'
import { STRUCTURED_AGENT_SESSION_START_WAIT_MS } from '../../../native-chat/agent-session-wire/delivery/structured-agent-session-send-settlement'

import {
  ensureStructuredAgentModelCatalogOwner,
  stopStructuredAgentModelCatalogOwner
} from '../model-catalog/structured-agent-model-catalog-wiring'

let installing: Promise<InstalledRuntime> | null = null
type InstallAttempt = { stage: string; controller: AbortController }
let installingAttempt: InstallAttempt | null = null
let stopping: Promise<void> | null = null
// Attachments install only through the host assembly, so they need no stop before it loads.
let stopAgentSessionAttachments: () => void = () => {}

export const CLAUDE_STRUCTURED_AUTH_POLICY_REQUIRED =
  'structured agent-session host requires a Claude auth policy resolver'

export const STRUCTURED_AGENT_LAUNCH_ARGS_REQUIRED =
  'structured agent-session host requires a launch arguments resolver'

export const STRUCTURED_AGENT_SESSION_LOGGER_REQUIRED =
  'structured agent-session host requires a logger'

/** As long as a chat's start may take; past it every caller would wait on one wedged install. */
export const STRUCTURED_AGENT_SESSION_INSTALL_WAIT_MS = STRUCTURED_AGENT_SESSION_START_WAIT_MS

const STRUCTURED_AGENT_SESSION_INSTALL_TIMED_OUT = `The chat host did not start within ${STRUCTURED_AGENT_SESSION_INSTALL_WAIT_MS / 1000} s.`

/** Formats the chat-host install timeout with the stage still awaited. */
export function formatStructuredAgentSessionInstallTimeout(stage?: string): string {
  return stage
    ? `${STRUCTURED_AGENT_SESSION_INSTALL_TIMED_OUT} Still waiting on: ${stage}.`
    : STRUCTURED_AGENT_SESSION_INSTALL_TIMED_OUT
}

/** Shares one awake deadline across the early startup record-store open and chat-host install. */
export async function ensureStructuredAgentSessionHostAfterStartupOpen(
  startupOpened: Promise<boolean> | undefined,
  ensureHost: (request?: StructuredAgentSessionHostRequest) => Promise<void>
): Promise<boolean> {
  if (!startupOpened) {
    await ensureHost()
    return true
  }
  const startedAt = awakeNow()
  const persisted = await withinAwakeDeadline(
    startupOpened,
    STRUCTURED_AGENT_SESSION_INSTALL_WAIT_MS,
    () =>
      formatStructuredAgentSessionInstallTimeout(describeInstallStage('opening chat record store'))
  )
  if (persisted === false) {
    return false
  }
  const remainingMs = STRUCTURED_AGENT_SESSION_INSTALL_WAIT_MS - (awakeNow() - startedAt)
  if (remainingMs <= 0) {
    throw new AwakeDeadlineError(
      formatStructuredAgentSessionInstallTimeout('initializing chat host')
    )
  }
  await ensureHost({ installWaitMs: remainingMs })
  return true
}

/** Background work that must not outlive the app or server: once it is shutting down, the host is
 *  never installed for it, even after waiting out a stop; it cancels instead. */
export type StructuredAgentSessionHostRequest = {
  refuseDuringShutdown?: boolean
  /** Optional tighter awake wait budget (capped at STRUCTURED_AGENT_SESSION_INSTALL_WAIT_MS) when sharing a startup deadline. */
  installWaitMs?: number
}

/** A factory runs only when this call installs: building deps has side effects (e.g. the bot tool-secret sweep). */
export function ensureStructuredAgentSessionHost(
  deps: StructuredAgentSessionRuntimeDeps | (() => StructuredAgentSessionRuntimeDeps),
  request: StructuredAgentSessionHostRequest = {}
): Promise<StructuredAgentSessionHost> {
  // Checked here, after every await its caller made and again after a stop it waited out.
  if (request.refuseDuringShutdown && isHostShuttingDown()) {
    return Promise.reject(
      Object.assign(new Error('structured_sessions_shutting_down'), { name: 'AbortError' })
    )
  }
  if (stopping) {
    return stopping.then(() => ensureStructuredAgentSessionHost(deps, request))
  }
  const waitMs =
    request.installWaitMs !== undefined
      ? Math.max(1, Math.min(STRUCTURED_AGENT_SESSION_INSTALL_WAIT_MS, request.installWaitMs))
      : undefined
  // A failed or wedged open must not poison the slot forever — the next call retries.
  let joinedExisting = true
  if (!installing) {
    joinedExisting = false
    const attempt: InstallAttempt = {
      controller: new AbortController(),
      stage: 'initializing chat host'
    }
    installingAttempt = attempt
    const work = install(typeof deps === 'function' ? deps() : deps, attempt)
    // An abandoned attempt's own refusal reaches no one.
    work.catch(() => {})
    const pending = withinAwakeDeadline(
      work,
      waitMs ?? STRUCTURED_AGENT_SESSION_INSTALL_WAIT_MS,
      () => formatStructuredAgentSessionInstallTimeout(describeInstallStage(attempt.stage))
    ).then(
      (installed) => {
        if (installingAttempt === attempt) {
          installingAttempt = null
        }
        return installed
      },
      (error) => {
        attempt.controller.abort()
        if (installingAttempt === attempt) {
          installingAttempt = null
        }
        if (installing === pending) {
          installing = null
        }
        throw error
      }
    )
    installing = pending
  }
  const host = installing.then((installed) => installed.host)
  if (!joinedExisting || waitMs === undefined) {
    return host
  }
  const active = installingAttempt
  return withinAwakeDeadline(host, waitMs, () =>
    formatStructuredAgentSessionInstallTimeout(
      active ? describeInstallStage(active.stage) : undefined
    )
  )
}

/** Wait until observed exits publish and host reconciliation settles; callbacks alone cannot tell callers when lease updates land. */
export async function waitForStructuredAgentSessionRecovery(): Promise<void> {
  const installed = await installing?.catch(() => null)
  await installed?.waitForRecovery()
}

/** Stop every provider child; retain failed teardowns for retry after the install slot clears. */
export function stopStructuredAgentSessionRuntime(options?: {
  trigger?: AgentSessionResumeTrigger
}): Promise<void> {
  if (!stopping) {
    const pending = finishStop(options?.trigger ?? structuredAgentSessionTeardownTrigger())
    stopping = pending
    void pending
      .finally(() => {
        if (stopping === pending) {
          stopping = null
        }
      })
      .catch(() => {})
  }
  return stopping
}

async function finishStop(trigger: AgentSessionResumeTrigger): Promise<void> {
  stopPRWatchRuntime()
  const pending = installing
  installingAttempt?.controller.abort()
  installing = null
  installingAttempt = null
  setStructuredAgentSessionHost(null)
  stopAgentSessionAttachments()
  const outstanding = new Set<InstalledRuntime>()
  const installed = pending?.then(
    (runtime) => outstanding.add(runtime),
    () => {}
  )
  const catalogStopped = Promise.resolve(installed).then(() =>
    stopStructuredAgentModelCatalogOwner()
  )
  const failures: unknown[] = []
  try {
    await storeSlot.retireAgentSessionRecordStore(async (recordStore) => {
      await installed
      if (recordStore) {
        const { stopBotSwitchJournal } = await import('../../../bots/bot-switch-journal')
        await stopBotSwitchJournal(recordStore.store)
      }
      setStructuredAgentSessionHost(null)
      stopAgentSessionAttachments()
      const teardownFailures: unknown[] = []
      const standalone =
        recordStore &&
        ![...outstanding].some((runtime) => runtime.journalDatabase === recordStore.journalDatabase)
      try {
        await storeSlot.closeAgentSessionRecordStoreDatabase(
          standalone ? recordStore.journalDatabase : undefined
        )
      } catch (error) {
        teardownFailures.push(error)
      }
      for (const runtime of outstanding) {
        try {
          await tearDownRuntime(runtime, trigger)
          outstanding.delete(runtime)
        } catch (error) {
          teardownFailures.push(error)
        }
      }
      throwTeardownFailures(teardownFailures)
    })
  } catch (error) {
    failures.push(error)
  }
  await catalogStopped
  await drainLegacyNativeChatVisualsMigrations()
  await agentModelCatalogStore.flushPersistence()
  throwTeardownFailures(failures)
}

function describeInstallStage(stage: string): string {
  const detail =
    stage === 'opening chat record store' && storeSlot.describeAgentSessionRecordStoreOpenStage?.()
  return detail ? `${stage} (${detail})` : stage
}

async function install(
  deps: StructuredAgentSessionRuntimeDeps,
  attempt: InstallAttempt
): Promise<InstalledRuntime> {
  // A default policy could attribute sign-in failures to the wrong account.
  if (typeof deps.resolveClaudeAuthPolicy !== 'function') {
    throw new Error(CLAUDE_STRUCTURED_AUTH_POLICY_REQUIRED)
  }
  if (typeof deps.resolveLaunchArgs !== 'function') {
    throw new Error(STRUCTURED_AGENT_LAUNCH_ARGS_REQUIRED)
  }
  const declared: Partial<StructuredAgentSessionLogger> | undefined = deps.logger
  if (typeof declared?.warn !== 'function' || typeof declared.error !== 'function') {
    throw new Error(STRUCTURED_AGENT_SESSION_LOGGER_REQUIRED)
  }
  const logger = neverThrowingStructuredAgentSessionLogger(deps.logger)
  // The store launch admission may already have opened; a failed install leaves it to that slot.
  const { stateDirectory, resolveAgentFullAccess } = deps
  attempt.stage = 'opening chat record store'
  const recordStorePromise = storeSlot.openAgentSessionRecordStoreOnce(
    withPRWatchRecovery({
      stateDirectory,
      legacySessionTabIds: deps.legacySessionTabIds ?? [],
      teammateHomeBots: deps.teammateHomeBots,
      hostId: deps.hostId,
      logger
    })
  )
  // Overlap independent I/O and module loading with cold record-store/worker startup.
  const { signal } = attempt.controller
  const visualsMigration = migrateLegacyNativeChatVisualsFolders(stateDirectory, logger, signal)
  void visualsMigration.catch(() => {})
  const assemblyPromise = import('./structured-agent-session-host-assembly')
  assemblyPromise.catch(() => {})

  try {
    const recordStore = await recordStorePromise
    assertInstalling(signal)
    const pendingStages = new Set<string>()
    const track = <T>(stage: string, work: Promise<T>): Promise<T> => {
      pendingStages.add(stage)
      attempt.stage = [...pendingStages].join(' and ')
      return work.finally(() => {
        pendingStages.delete(stage)
        attempt.stage = [...pendingStages].join(' and ')
      })
    }
    const backfillPromise = resolveAgentFullAccess
      ? Promise.resolve()
          .then(() => recordStore.store.backfillChatPermissionModes(resolveAgentFullAccess))
          .catch((error: unknown) =>
            logger.warn('saving existing chat permission choices failed', {
              scope: 'permission-mode-backfill',
              error
            })
          )
      : null
    const [catalogOwner] = await Promise.all([
      track('initializing model catalog', ensureStructuredAgentModelCatalogOwner(deps)),
      backfillPromise && track('backfilling chat permission modes', backfillPromise)
    ])
    // Before the host serves reads: a chat opened right after an update finds its visuals in place.
    attempt.stage = 'migrating legacy chat visuals'
    await visualsMigration
    attempt.stage = 'loading chat host assembly'
    const { installOnJournal } = await assemblyPromise
    assertInstalling(signal)
    const attachments = await import('./structured-agent-session-attachment-wiring')
    stopAgentSessionAttachments = attachments.stopAgentSessionAttachments
    assertInstalling(signal)
    attempt.stage = 'recovering bot provider switches'
    const { recoverBotSwitch } = await import('./bot-switch-recovery')
    assertInstalling(signal)
    await recoverBotSwitch(recordStore.store, stateDirectory, deps.botSwitchCommit, deps.isBotHome)
    assertInstalling(signal)
    attempt.stage = 'installing chat host'
    return await installOnJournal({ ...deps, logger }, recordStore, catalogOwner)
  } catch (error) {
    attempt.controller.abort()
    await visualsMigration.catch(() => {})
    throw error
  }
}
