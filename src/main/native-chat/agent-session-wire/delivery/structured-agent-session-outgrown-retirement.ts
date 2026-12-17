// Replace a chat's agent the chat outgrew: before a send's handover, or after an account switch.

import {
  launchToolsRefreshDue,
  type LaunchToolsRefresh,
  type StructuredAgentSessionDeliveryLoopDeps
} from './structured-agent-session-delivery-loop-deps'
import type { AgentJournalSubmission } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { effectiveHandoverExecutionOptions } from './structured-agent-session-handover-dispatch'
import type { StructuredAgentSessionClientDelivery } from '../publication/subscribers/structured-agent-session-client-delivery'
import type {
  StructuredAgentSessionHostDeps,
  StructuredAgentSessionHostSession
} from '../host/structured-agent-session-host-types'
import {
  launchedUnderOtherAccount,
  retireOutgrownStructuredAgentSessionChild,
  structuredAgentSessionChildOwesWork,
  type OutgrownAccountSwitchOutcome
} from '../recovery/structured-agent-session-outgrown-child'
import { agentSessionRunLaunchFence } from '../../../../shared/agent-session/lifecycle/agent-session-run-placement'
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

export type StructuredAgentSessionOutgrownRetirement = (
  sessionId: string,
  continuingId: string | undefined,
  next: AgentJournalSubmission | undefined,
  /** An account switch, told of a selection while `committed()` holds. */
  committed?: () => boolean
) => Promise<OutgrownAccountSwitchOutcome>

type AccountReadsDeps = Pick<
  StructuredAgentSessionHostDeps,
  'store' | 'adapter' | 'launchAccountHome'
>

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
  const { launchAccountHome, launchAccountKey, launchAuthRetired } = childAccountReads(
    deps,
    sessionId
  )
  return launchedUnderOtherAccount(
    sessions.get(sessionId)?.child ?? null,
    launchAccountHome,
    launchAccountKey,
    launchAuthRetired
  )
}

export async function launchInstructionsChangedForSession(
  deps: Pick<
    StructuredAgentSessionHostDeps,
    'store' | 'agents' | 'hasOpenDispatch' | 'launchInstructionsChanged'
  >,
  sessionId: string
): Promise<boolean> {
  if (!deps.launchInstructionsChanged) {
    return false
  }
  const record = deps.store.getRecord(sessionId)
  if (
    !record ||
    deps.agents.definition(record.provider)?.instructionsEachStart !== true ||
    deps.hasOpenDispatch?.(record) === true
  ) {
    return false
  }
  return (await deps.launchInstructionsChanged(sessionId).catch(() => false)) === true
}

async function keptInstructionsRefreshAllowed(
  adapter: Pick<StructuredAgentSessionHostDeps['adapter'], 'keptLaunchOutgrown'>,
  sessionId: string,
  owes: () => Promise<boolean>
): Promise<boolean> {
  const kept = await adapter.keptLaunchOutgrown?.(sessionId, true, owes)
  return kept !== false && kept !== 'pending'
}

function createLaunchInstructionsRefreshDue(
  deps: Pick<
    StructuredAgentSessionHostDeps,
    'store' | 'agents' | 'adapter' | 'hasOpenDispatch' | 'launchInstructionsChanged'
  >,
  sessions: ReadonlyMap<string, StructuredAgentSessionHostSession>,
  owesWork: (sessionId: string, continuingId: string) => Promise<boolean>
): ((sessionId: string, continuingId: string) => Promise<LaunchToolsRefresh>) | undefined {
  if (!deps.launchInstructionsChanged) {
    return undefined
  }
  return async (sessionId, continuingId) => {
    const child = sessions.get(sessionId)?.child
    if (!child || child.phase !== 'ready' || child.close) {
      return 'not-due'
    }
    if (!(await launchInstructionsChangedForSession(deps, sessionId))) {
      return 'not-due'
    }
    let owed: Promise<boolean> | undefined
    const owes = () => (owed ??= owesWork(sessionId, continuingId))
    const kept = await deps.adapter.keptLaunchOutgrown?.(sessionId, true, owes)
    if (kept === 'pending') {
      return 'pending'
    }
    if (kept === false || (await owes())) {
      return 'not-due'
    }
    return 'due'
  }
}

export function createHostLaunchRefreshDeps(
  deps: Pick<
    StructuredAgentSessionHostDeps,
    'store' | 'agents' | 'adapter' | 'hasOpenDispatch' | 'launchTools' | 'launchInstructionsChanged'
  >,
  sessions: ReadonlyMap<string, StructuredAgentSessionHostSession>,
  owesWork: (sessionId: string, continuingId: string) => Promise<boolean>
): Pick<
  StructuredAgentSessionDeliveryLoopDeps,
  'launchToolsRefreshDue' | 'launchInstructionsRefreshDue'
> {
  const toolsRefreshDue = launchToolsRefreshDue(deps.launchTools, owesWork, (id, outdated, owes) =>
    deps.adapter.keptLaunchOutgrown?.(id, outdated, owes)
  )
  const instructionsRefreshDue = createLaunchInstructionsRefreshDue(deps, sessions, owesWork)
  return {
    ...(toolsRefreshDue ? { launchToolsRefreshDue: toolsRefreshDue } : {}),
    ...(instructionsRefreshDue ? { launchInstructionsRefreshDue: instructionsRefreshDue } : {})
  }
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
    if (await input.readStopping(sessionId)) {
      return sessions.get(sessionId)?.child ? 'deferred' : 'current'
    }
    const session = sessions.get(sessionId)
    return await retireOutgrownStructuredAgentSessionChild(sessionId, session, {
      next,
      requiresModelTransitionRestart: (submission) =>
        session?.child?.phase === 'ready' &&
        deps.adapter.requiresModelTransitionRestart?.({
          sessionId,
          fence: session.child.fence,
          executionOptions: effectiveHandoverExecutionOptions(
            deps.store.getRecord(sessionId),
            submission
          )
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
      runLaunchFence: session?.child
        ? agentSessionRunLaunchFence(deps.store.getRecord(sessionId), session.child.fence)
        : undefined,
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
      launchInstructionsChanged: async () =>
        (await launchInstructionsChangedForSession(deps, sessionId)) &&
        (await keptInstructionsRefreshAllowed(deps.adapter, sessionId, () =>
          structuredAgentSessionChildOwesWork(input.retainedWork(sessionId, continuingId))
        )),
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
 *  another account than the committed selection and owes no work. A starting or busy child defers
 *  retirement so the next idle edge retires it without waiting for an idle sweep or another send. */
export function retireStructuredAgentSessionChildOnOtherAccount(
  sessionId: string,
  input: {
    sessions: ReadonlyMap<string, StructuredAgentSessionHostSession>
    serialize: <T>(sessionId: string, task: () => Promise<T>) => Promise<T>
    delivering: (sessionId: string) => boolean
    startingFlight?: (sessionId: string) => boolean
    retire: StructuredAgentSessionOutgrownRetirement
    committed: () => boolean
  }
): Promise<OutgrownAccountSwitchOutcome> {
  // Defer without queueing on the chat's serialization lane while an acquire/start owns it.
  if (!input.sessions.get(sessionId)?.child && input.startingFlight?.(sessionId) === true) {
    return Promise.resolve(input.committed() ? 'deferred' : 'current')
  }
  return input.serialize(sessionId, async () => {
    const session = input.sessions.get(sessionId)
    if (!session?.child) {
      return input.committed() && input.startingFlight?.(sessionId) === true
        ? 'deferred'
        : 'current'
    }
    if (input.delivering(sessionId)) {
      return input.committed() ? 'deferred' : 'current'
    }
    const { submission } = await session.journal.reads.input({ kind: 'first-queued' })
    if (submission) {
      return input.committed() ? 'deferred' : 'current'
    }
    return await input.retire(sessionId, undefined, undefined, input.committed)
  })
}
