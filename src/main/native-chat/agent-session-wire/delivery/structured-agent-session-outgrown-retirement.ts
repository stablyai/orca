// Replace a chat's agent the chat outgrew: before a send's handover, or after an account switch.

import { manualSwitchFloorForChild } from '../recovery/structured-agent-session-manual-switch-floor'
import type { AgentJournalSubmission } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { StructuredAgentSessionClientDelivery } from '../publication/subscribers/structured-agent-session-client-delivery'
import type {
  StructuredAgentSessionHostDeps,
  StructuredAgentSessionHostSession,
  StructuredAgentSessionProviderChild
} from '../host/structured-agent-session-host-types'
import {
  launchedUnderOtherAccount,
  retireOutgrownStructuredAgentSessionChild,
  structuredAgentSessionChildOwesWork
} from '../recovery/structured-agent-session-outgrown-child'
import { readJournalSqlWorkAnswerOnce } from '../../agent-session-journal/journal-sql-work-answer'
import {
  captureHostStructuredAgentSessionWork,
  readHostStructuredAgentSessionWork
} from '../observations/structured-agent-session-read-work'
import {
  structuredAgentSessionLaunchPermission,
  structuredAgentSessionInputCompilerPermission
} from '../options/structured-agent-session-launch-permission'

type RetirementDeps = Parameters<typeof retireOutgrownStructuredAgentSessionChild>[2]

export function retainedStructuredAgentSessionWork(
  source: {
    deps: Pick<StructuredAgentSessionHostDeps, 'store' | 'adapter'>
    sessions: ReadonlyMap<string, StructuredAgentSessionHostSession>
  } & Pick<StructuredAgentSessionClientDelivery, 'readChildWork' | 'childWorkOpen'>,
  id: string,
  continuingId?: string
): RetirementDeps['work'] {
  const { deps, sessions } = source
  return {
    currentWork: () =>
      readHostStructuredAgentSessionWork({ store: deps.store, sessions }, id, {
        kind: 'child-work'
      }),
    childWork: () => source.readChildWork(id),
    childWorkOpen: () => source.childWorkOpen(id),
    nonAgentChildWorkOpen: () => source.childWorkOpen(id, 'non-agent'),
    // Durable orchestration dispatch custody survives idle-child eviction, so only live child work blocks replacement.
    providerHoldsDispatch: () =>
      deps.adapter.holdsDispatch?.(id) === true ||
      [...(sessions.get(id)?.child?.heldSends?.() ?? [])].some(
        (message) => message !== continuingId
      )
  }
}

type StructuredAgentSessionOutgrownRetirement = (
  sessionId: string,
  continuingId: string | undefined,
  next: AgentJournalSubmission | undefined,
  /** An account switch, told of a selection while `committed()` holds. */
  committed?: () => boolean
) => Promise<void>

type AccountReadsDeps = Pick<
  StructuredAgentSessionHostDeps,
  'store' | 'adapter' | 'launchAccountHome' | 'usageLimitAutoContinue'
>

/** Healthy live runs stay on their launched account after an automatic switch until a later manual
 *  choice advances the provider's switch floor past that run's launch. */
function childStaysOnAutomaticAccountSwitch(
  deps: Pick<StructuredAgentSessionHostDeps, 'store' | 'usageLimitAutoContinue'>,
  sessionId: string,
  child: StructuredAgentSessionProviderChild | null | undefined
): boolean {
  if (!child || child.manualSwitchRetired) {
    return false
  }
  const record = deps.store.getRecord(sessionId)
  const floor =
    record &&
    record.location.executionHostId === deps.store.hostId &&
    record.location.wslDistro === null
      ? manualSwitchFloorForChild(
          deps.usageLimitAutoContinue?.automaticSwitchAdapters?.get(record.provider)
        )
      : undefined
  if (floor === undefined) {
    return false
  }
  if (
    (child.manualSwitchFloor !== undefined && floor > child.manualSwitchFloor) ||
    (child.launchedAt !== undefined && floor > child.launchedAt)
  ) {
    child.manualSwitchRetired = true
    return false
  }
  return true
}

function childAccountReads(deps: AccountReadsDeps, sessionId: string) {
  return {
    launchAccountHome: async () => {
      const record = deps.store.getRecord(sessionId)
      return record ? ((await deps.launchAccountHome?.(record, 'identity')) ?? null) : null
    },
    launchAccountKey: () => deps.adapter.launchAccountKey?.(sessionId) ?? null,
    launchAuthRetired: () => deps.adapter.launchAuthRetired?.(sessionId) === true
  }
}

export function structuredAgentSessionChildOnOtherAccount(
  deps: AccountReadsDeps,
  sessions: ReadonlyMap<string, StructuredAgentSessionHostSession>,
  sessionId: string
): Promise<boolean> {
  const child = sessions.get(sessionId)?.child ?? null
  const { launchAccountHome, launchAccountKey, launchAuthRetired } = childAccountReads(
    deps,
    sessionId
  )
  return launchedUnderOtherAccount(
    child,
    launchAccountHome,
    launchAccountKey,
    launchAuthRetired,
    childStaysOnAutomaticAccountSwitch(deps, sessionId, child)
      ? { ignoreSelectionMismatch: true }
      : undefined
  )
}

export function createStructuredAgentSessionOutgrownRetirement(input: {
  deps: StructuredAgentSessionHostDeps
  sessions: ReadonlyMap<string, StructuredAgentSessionHostSession>
  retainedWork: (sessionId: string, continuingId?: string) => RetirementDeps['work']
  readStopping: StructuredAgentSessionClientDelivery['readStopping']
  stopOutgrownAgent: (sessionId: string, onlyIf?: () => boolean) => Promise<void>
}): StructuredAgentSessionOutgrownRetirement {
  const { deps, sessions } = input
  const { launchTools } = deps
  const workHost = { store: deps.store, sessions }
  return async (sessionId, continuingId, next, committed) => {
    // Defer retirement while personal Stop holds handover; its next step decides.
    const session = (await input.readStopping(sessionId)) ? undefined : sessions.get(sessionId)
    await retireOutgrownStructuredAgentSessionChild(sessionId, session, {
      next,
      requiresModelTransitionRestart: (submission) =>
        session?.child?.phase === 'ready' &&
        deps.adapter.requiresModelTransitionRestart?.({
          sessionId,
          fence: session.child.fence,
          executionOptions: submission.options
        }) === true,
      work: input.retainedWork(sessionId, continuingId),
      launchPermission: async () => {
        const record = deps.store.getRecord(sessionId)
        return (
          structuredAgentSessionInputCompilerPermission(session?.journal, continuingId) ??
          (record ? structuredAgentSessionLaunchPermission(deps, record) : null)
        )
      },
      permissionRequiresAcquisition: (mode) =>
        structuredAgentSessionInputCompilerPermission(session?.journal, continuingId)
          ? true
          : (deps.adapter.permissionModeRequiresAcquisition?.(sessionId, mode) ??
            mode !== session?.child?.permissionMode),
      stopAgent: (sessionId, onlyIf) => {
        deps.store.requireWritableRecord(sessionId)
        return input.stopOutgrownAgent(sessionId, onlyIf)
      },
      ...childAccountReads(deps, sessionId),
      ...(!committed && childStaysOnAutomaticAccountSwitch(deps, sessionId, session?.child)
        ? { ignoreAutomaticAccountMismatch: true }
        : {}),
      launchToolsChanged: async () => {
        const kept = await deps.adapter.keptLaunchOutgrown?.(
          sessionId,
          launchTools?.outdated(sessionId) === true,
          () => structuredAgentSessionChildOwesWork(input.retainedWork(sessionId, continuingId))
        )
        // Pending: not durable yet, so not retired here; the send's handover holds it.
        return kept === 'pending'
          ? false
          : (kept ?? (await launchTools?.changed(sessionId)) === true)
      },
      launchCliOutdated: async () => {
        if (session?.child?.phase !== 'ready') {
          return false
        }
        const outdated = await deps.adapter.requiresCliUpgradeRestart?.(
          sessionId,
          session.child.fence,
          () => structuredAgentSessionChildOwesWork(input.retainedWork(sessionId, continuingId))
        )
        // Pending: reattached replay is not acked yet; fresh-input admission waits for it.
        return outdated === true
      },
      logger: deps.logger,
      ...(committed && session
        ? {
            accountSwitch: {
              committed,
              // One attempt: provider writes that keep moving the journal leave the agent alone
              // rather than holding the chat's lane.
              currentWorkOnce: () =>
                readJournalSqlWorkAnswerOnce(
                  session.journal,
                  () => captureHostStructuredAgentSessionWork(workHost, sessionId, session.journal),
                  { kind: 'child-work' }
                )
            }
          }
        : {})
    })
  }
}

/** After an account switch: stop the chat's agent, under the chat's serialization, when it runs on
 *  another account than the committed selection and owes no work. A running delivery or a queued
 *  send leaves it to that send's handover, which replaces it as before. */
export function retireStructuredAgentSessionChildOnOtherAccount(
  sessionId: string,
  input: {
    sessions: ReadonlyMap<string, StructuredAgentSessionHostSession>
    serialize: <T>(sessionId: string, task: () => Promise<T>) => Promise<T>
    delivering: (sessionId: string) => boolean
    retire: StructuredAgentSessionOutgrownRetirement
    committed: () => boolean
  }
): Promise<void> {
  return input.serialize(sessionId, async () => {
    const session = input.sessions.get(sessionId)
    if (!session?.child || input.delivering(sessionId)) {
      return
    }
    const { submission } = await session.journal.reads.input({ kind: 'first-queued' })
    if (!submission) {
      await input.retire(sessionId, undefined, undefined, input.committed)
    }
  })
}
