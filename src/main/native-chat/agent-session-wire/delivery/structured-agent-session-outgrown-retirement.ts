// Replace a chat's agent the chat outgrew: before a send's handover, or after an account switch.

import { sessionClaudeAccountBinding } from '#shared/agent-accounts/claude/claude-session-account'
import { installedClaudeLaunchBinding } from '../../../claude-accounts/selection/claude-workspace-account-binding'
import { provenAccountId } from '../../../runtime/agent-session/records/agent-session-account-move'
import { trackIdleAccountReplacement } from '../../../telemetry/automatic-account-switch-telemetry'
import type { AgentJournalSubmission } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { effectiveHandoverExecutionOptions } from './structured-agent-session-handover-dispatch'
import type { StructuredAgentSessionClientDelivery } from '../publication/subscribers/structured-agent-session-client-delivery'
import type {
  StructuredAgentSessionHostDeps,
  StructuredAgentSessionHostSession
} from '../host/structured-agent-session-host-types'
import {
  launchedOffPickedAccount,
  launchedUnderOtherAccount
} from '../recovery/structured-agent-session-child-launch-account'
import {
  retireOutgrownStructuredAgentSessionChild,
  structuredAgentSessionChildOwesWork,
  type OutgrownAccountSwitchOutcome
} from '../recovery/structured-agent-session-outgrown-child'
import { agentSessionRunLaunchFence } from '../../../../shared/agent-session/lifecycle/agent-session-run-placement'
import { readJournalSqlWorkAnswerOnce } from '../../agent-session-journal/current-work/journal-sql-work-answer'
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
  committed?: () => boolean,
  keepChild?: boolean
) => Promise<OutgrownAccountSwitchOutcome>

type AccountReadsDeps = Pick<
  StructuredAgentSessionHostDeps,
  'store' | 'adapter' | 'launchAccountHome' | 'usageLimitAutoContinue' | 'now'
>

export function liveAccountPolicy(
  deps: AccountReadsDeps,
  sessionId: string,
  child: StructuredAgentSessionHostSession['child'],
  next?: AgentJournalSubmission
) {
  const adapters = deps.usageLimitAutoContinue?.automaticSwitchAdapters
  if (!child || !adapters) {
    return
  }
  const record = deps.store.getRecord(sessionId)
  if (
    !record ||
    record.location.executionHostId !== deps.store.hostId ||
    record.location.wslDistro !== null
  ) {
    return
  }
  const { provider } = record
  if (provider !== 'claude' && provider !== 'codex') {
    return
  }
  // An account the person chose for the chat or its project outranks staying after a switch.
  if (
    typeof record.claudeAccountRepick === 'number' ||
    (provider === 'claude' &&
      installedClaudeLaunchBinding(
        record.location.workspaceId,
        sessionClaudeAccountBinding(record)
      ))
  ) {
    return
  }
  const account =
    record.launchedAccount?.fence === child.fence ? provenAccountId(record) : undefined
  const model =
    (next && effectiveHandoverExecutionOptions(record, next)?.model) ?? record.options?.model
  const live = adapters.get(provider)?.liveAccount?.(account, model, (deps.now ?? Date.now)())
  if (live) {
    return {
      keepChild: live === 'healthy',
      accountReplaced: (override?: 'spent') =>
        trackIdleAccountReplacement(provider, override ?? live)
    }
  }
  return undefined
}

function childAccountReads(deps: AccountReadsDeps, sessionId: string) {
  return {
    launchAccountHome: async () => {
      const record = deps.store.getRecord(sessionId)
      return record ? ((await deps.launchAccountHome?.(record, 'identity')) ?? null) : null
    },
    launchAccountKey: () => deps.adapter.launchAccountKey?.(sessionId) ?? null,
    launchAuthRetired: () => deps.adapter.launchAuthRetired?.(sessionId) === true,
    launchAuthSwitched: () => deps.adapter.launchAuthSwitched?.(sessionId) === true
  }
}

export function structuredAgentSessionAccountMismatchReads(
  deps: AccountReadsDeps,
  sessions: ReadonlyMap<string, StructuredAgentSessionHostSession>
) {
  const owesAccountPick = (sessionId: string): boolean =>
    typeof deps.store.getRecord(sessionId)?.claudeAccountRepick === 'number'
  return {
    owesAccountPick,
    childOnOtherAccount: (sessionId: string, next: AgentJournalSubmission): Promise<boolean> => {
      const { launchAccountHome, launchAccountKey, launchAuthRetired } = childAccountReads(
        deps,
        sessionId
      )
      const child = sessions.get(sessionId)?.child ?? null
      return (owesAccountPick(sessionId) ? launchedOffPickedAccount : launchedUnderOtherAccount)(
        child,
        launchAccountHome,
        launchAccountKey,
        launchAuthRetired,
        liveAccountPolicy(deps, sessionId, child, next)?.keepChild
      )
    }
  }
}

/** The chat's own account pick, read once per pass from its record: settling clears only that
 *  pick, so one made while the pass ran still replaces the agent. */
function durableAccountRepick(
  deps: Pick<StructuredAgentSessionHostDeps, 'store' | 'logger'>,
  sessionId: string
): RetirementDeps['accountRepick'] {
  const read = () => deps.store.getRecord(sessionId)?.claudeAccountRepick
  const mark = read()
  return {
    pending: () => typeof mark === 'number',
    latest: () => read() === mark,
    settle: () => {
      if (typeof mark !== 'number') {
        return
      }
      deps.store
        .updateRecord(sessionId, { kind: 'claude-account-repick-settled', pick: mark })
        .catch((error: unknown) =>
          deps.logger.warn('settling an account pick failed', {
            scope: 'outgrown-child',
            sessionId,
            error
          })
        )
    }
  }
}

export function createStructuredAgentSessionOutgrownRetirement(input: {
  deps: StructuredAgentSessionHostDeps
  sessions: ReadonlyMap<string, StructuredAgentSessionHostSession>
  retainedWork: (sessionId: string, continuingId?: string) => RetirementDeps['work']
  readStopping: StructuredAgentSessionClientDelivery['readStopping']
  stopOutgrownAgent: RetirementDeps['stopAgent']
}): StructuredAgentSessionOutgrownRetirement {
  const { deps, sessions } = input
  const { launchTools } = deps
  const workHost = { store: deps.store, sessions }
  return async (sessionId, continuingId, next, committed, keepChild) => {
    // Defer retirement while personal Stop holds handover; its next step decides.
    if (await input.readStopping(sessionId)) {
      return sessions.get(sessionId)?.child ? 'deferred' : 'current'
    }
    const session = sessions.get(sessionId)
    const policy =
      keepChild === undefined
        ? liveAccountPolicy(deps, sessionId, session?.child ?? null, next)
        : undefined
    const account = childAccountReads(deps, sessionId)
    let retired = false
    return await retireOutgrownStructuredAgentSessionChild(sessionId, session, {
      next,
      keepChild: keepChild ?? policy?.keepChild,
      ...account,
      launchAuthRetired: () => {
        retired = account.launchAuthRetired()
        return retired
      },
      accountReplaced: (override) => {
        if (!retired) {
          policy?.accountReplaced(override)
        }
      },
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
      stopAgent: (sessionId, onlyIf, onEvicted) => {
        deps.store.requireWritableRecord(sessionId)
        return input.stopOutgrownAgent(sessionId, onlyIf, onEvicted)
      },
      ...(committed ? {} : { accountRepick: durableAccountRepick(deps, sessionId) }),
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
