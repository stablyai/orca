// Install lazily after Electron finalizes the profile path; runtimes without structured requests need no store. Journal-open failures install a refusal.

import { stopPRWatchRuntime, withPRWatchRecovery } from '../lifecycle/pr-watch-runtime'
import { isHostShuttingDown } from '../../../startup/quit/host-shutdown-state'
import type { AgentSessionResumeTrigger } from '../../../../shared/agent-session/lifecycle/resume/agent-session-resume-marker'
import {
  structuredAgentSessionTeardownTrigger,
  tearDownRuntime,
  type InstalledRuntime
} from './structured-agent-session-runtime-teardown'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { stopAgentSessionAttachments } from './structured-agent-session-attachment-wiring'
import {
  closeAgentSessionRecordStoreDatabase,
  openAgentSessionRecordStoreOnce,
  retireAgentSessionRecordStore
} from '../records/agent-session-record-store-slot'
import { agentModelCatalogStore } from '../../../native-chat/agent-model-catalog/agent-model-catalog-store'
import {
  neverThrowingStructuredAgentSessionLogger,
  type StructuredAgentSessionLogger
} from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { migrateLegacyNativeChatVisualsFolders } from '../../../native-chat/conversation-files/native-chat-scratch-folder-migration'

import type { StructuredAgentSessionRuntimeDeps } from './structured-agent-session-runtime-contract'

import {
  ensureStructuredAgentModelCatalogOwner,
  stopStructuredAgentModelCatalogOwner
} from '../model-catalog/structured-agent-model-catalog-wiring'

let installing: Promise<InstalledRuntime> | null = null
let stopping: Promise<void> | null = null

export const CLAUDE_STRUCTURED_AUTH_POLICY_REQUIRED =
  'structured agent-session host requires a Claude auth policy resolver'

export const STRUCTURED_AGENT_LAUNCH_ARGS_REQUIRED =
  'structured agent-session host requires a launch arguments resolver'

export const STRUCTURED_AGENT_SESSION_LOGGER_REQUIRED =
  'structured agent-session host requires a logger'

export const STRUCTURED_AGENT_SESSION_HOST_SHUTTING_DOWN =
  'structured agent-session host is shutting down'

/** Cancels a request for the chat host once the app or server is shutting down: teardown owns it. */
export class StructuredAgentSessionHostShutdownError extends Error {
  constructor() {
    super(STRUCTURED_AGENT_SESSION_HOST_SHUTTING_DOWN)
    this.name = 'AbortError'
  }
}

/** A factory runs only when this call installs: building deps has side effects (e.g. the bot tool-secret sweep).
 *  Once the host is shutting down nothing installs: a host still up is returned until its stop
 *  begins, and every later request is cancelled instead of reinstalling after the stop. */
export function ensureStructuredAgentSessionHost(
  deps: StructuredAgentSessionRuntimeDeps | (() => StructuredAgentSessionRuntimeDeps)
): Promise<StructuredAgentSessionHost> {
  if (isHostShuttingDown() && (stopping || !installing)) {
    return Promise.reject(new StructuredAgentSessionHostShutdownError())
  }
  if (stopping) {
    return stopping.then(() => ensureStructuredAgentSessionHost(deps))
  }
  // A failed open must not poison the slot forever — the next call retries.
  if (!installing) {
    const pending = install(typeof deps === 'function' ? deps() : deps).catch((error) => {
      if (installing === pending) {
        installing = null
      }
      throw error
    })
    installing = pending
  }
  return installing.then((installed) => installed.host)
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
  installing = null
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
    await retireAgentSessionRecordStore(async (recordStore) => {
      await installed
      setStructuredAgentSessionHost(null)
      stopAgentSessionAttachments()
      const teardownFailures: unknown[] = []
      const standalone =
        recordStore &&
        ![...outstanding].some((runtime) => runtime.journalDatabase === recordStore.journalDatabase)
      try {
        await closeAgentSessionRecordStoreDatabase(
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
      if (teardownFailures.length === 1) {
        throw teardownFailures[0]
      }
      if (teardownFailures.length > 1) {
        throw new AggregateError(
          teardownFailures,
          'structured agent-session runtime teardown failed'
        )
      }
    })
  } catch (error) {
    failures.push(error)
  }
  await catalogStopped
  await agentModelCatalogStore.flushPersistence()
  if (failures.length === 1) {
    throw failures[0]
  }
  if (failures.length > 1) {
    throw new AggregateError(failures, 'structured agent-session runtime teardown failed')
  }
}

async function install(deps: StructuredAgentSessionRuntimeDeps): Promise<InstalledRuntime> {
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
  const recordStore = await openAgentSessionRecordStoreOnce(
    withPRWatchRecovery({
      stateDirectory: deps.stateDirectory,
      legacySessionTabIds: deps.legacySessionTabIds ?? [],
      hostId: deps.hostId,
      logger
    })
  )
  const catalogOwner = await ensureStructuredAgentModelCatalogOwner(deps)
  try {
    // Without the Arguments source there is nothing to fill from; missing modes run Ask.
    if (deps.resolveAgentFullAccess) {
      await recordStore.store.backfillChatPermissionModes(deps.resolveAgentFullAccess)
    }
  } catch (error) {
    // Missing choices safely run Ask; the next host install retries this pass.
    logger.warn('saving existing chat permission choices failed', {
      scope: 'permission-mode-backfill',
      error
    })
  }
  // Before the host serves reads: a chat opened right after an update finds its visuals in place.
  await migrateLegacyNativeChatVisualsFolders(deps.stateDirectory, logger)
  const { installOnJournal } = await import('./structured-agent-session-host-assembly')
  return await installOnJournal({ ...deps, logger }, recordStore, catalogOwner)
}
