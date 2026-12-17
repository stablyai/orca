import {
  openStructuredAgentSession,
  structuredSessionOpenFailure,
  type StructuredSessionOpenSource,
  type StructuredSessionOpenResult,
  type StructuredSessionOpenDeps
} from '../../../../../shared/agent-session/view/open-structured-agent-session'
import {
  findStructuredAgentSessionTab,
  activateStructuredAgentSessionById
} from '../structured-agent-session-tab-activation'
import { useAppStore } from '@/store/index'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '../../workspace/ownership/worktree-runtime-owner'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/rpc/targets/runtime-client-target'
import { executionHostIdForStructuredTarget } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { throwIfSignalAborted } from '../../../../../shared/concurrency/abort-signal-reason'
import {
  captureBotGroupMemberTarget,
  wrapLocateForBotGroupMember,
  type LocatedBotGroupMember
} from './open-bot-group-member-room'
import {
  callStructuredSessionParty,
  refreshPairedStructuredSessionTab,
  revealStructuredSession,
  withStructuredSessionRestoreTimeout
} from './structured-session-restore'
import { pairedBotThreadRecovery, revealedChat } from './paired-bot-thread-recovery'
import { nextReceivedSessionTabsFrame } from '@/runtime/web-session-tabs-sync/state'
import { refreshLocalStructuredSessionWorktreeTabs } from '@/runtime/local-structured-session-tabs-sync/inventory-refresh'
import { historyChatOpenKey, watchChatOpenIntent, type ChatOpenIntent } from './chat-open-intent'
import { withChatOpenPickFence } from './chat-open-still-wanted'
import type { StructuredSessionOpenAdapterDeps } from './structured-session-open-adapter-deps'

export type { StructuredSessionOpenAdapterDeps } from './structured-session-open-adapter-deps'

const defaultDeps: StructuredSessionOpenAdapterDeps = {
  activate: activateStructuredAgentSessionById,
  tabs: (target, owner) => {
    const tab = findStructuredAgentSessionTab(useAppStore.getState().unifiedTabsByWorktree, {
      workspaceId: target.worktreeId,
      sessionId: target.sessionId,
      target: owner
    })
    return tab ? [{ id: tab.id, sessionId: tab.entityId, agent: tab.agentSessionAgent }] : []
  },
  refresh: async ({ worktreeId, sessionId }, owner, options) => {
    await (owner.kind === 'environment'
      ? refreshPairedStructuredSessionTab(owner.environmentId, worktreeId, sessionId, options)
      : withStructuredSessionRestoreTimeout(refreshLocalStructuredSessionWorktreeTabs(worktreeId)))
  },
  reveal: revealStructuredSession
}

export function pairedBotThreadOpenDeps(
  linkedWorkspaceId: string,
  linkedSessionId: string,
  target: RuntimeClientTarget,
  signal: AbortSignal,
  current: () => boolean,
  activate: StructuredSessionOpenAdapterDeps['activate']
): StructuredSessionOpenAdapterDeps {
  const recovery =
    target.kind === 'environment'
      ? pairedBotThreadRecovery(target, linkedWorkspaceId, linkedSessionId, signal)
      : undefined
  return {
    ...defaultDeps,
    current,
    signal,
    activate,
    locate: recovery?.locate,
    reveal: recovery?.reveal ?? ((target) => revealStructuredSession({ ...target, signal })),
    refresh: async ({ worktreeId, sessionId }, owner, options) => {
      if (await recovery?.resumePending()) {
        return
      }
      if (!current()) {
        return
      }
      const minimumReceivedFrame =
        owner.kind === 'environment' && worktreeId === linkedWorkspaceId
          ? (recovery?.minimumInventoryFrame() ?? options.minimumReceivedFrame)
          : options.minimumReceivedFrame
      await defaultDeps.refresh({ worktreeId, sessionId }, owner, {
        ...options,
        minimumReceivedFrame
      })
    }
  }
}

export type StructuredSessionOpenOutcome = 'activated' | 'gone' | 'host-cannot-open' | 'unavailable'

export function structuredSessionOpenOutcome(
  result: StructuredSessionOpenResult
): StructuredSessionOpenOutcome {
  if (result.kind === 'opened') {
    return 'activated'
  }
  if (result.kind === 'failed' && result.failure.reason === 'gone') {
    return 'gone'
  }
  if (result.kind === 'failed' && result.failure.reason === 'unsupported') {
    return 'host-cannot-open'
  }
  return 'unavailable'
}

type DesktopInteractionOptions = {
  target?: RuntimeClientTarget
  deps?: StructuredSessionOpenAdapterDeps
  intent?: ChatOpenIntent
  current?: () => boolean
  beforeEffect?: () => Promise<boolean>
  locate?: StructuredSessionOpenDeps['locate']
  initialize?: () => boolean
  onGroupMember?: (member: LocatedBotGroupMember) => void
  present: (result: StructuredSessionOpenResult, owner: RuntimeClientTarget) => void
  onError?: () => void
}

const activationsInFlight = new Map<
  string,
  { current: () => boolean; result: Promise<StructuredSessionOpenResult> }
>()

/** Admission precedes every owner effect; joiners only observe the rich settlement. */
export async function openDesktopStructuredSessionInteraction(
  source: StructuredSessionOpenSource,
  options: DesktopInteractionOptions
): Promise<StructuredSessionOpenResult> {
  const seedWorkspace =
    source.kind === 'history'
      ? source.structuredSession.workspaceId
      : source.kind === 'notification'
        ? source.worktreeId
        : source.fallback?.worktreeId
  let owner: RuntimeClientTarget
  try {
    owner =
      options.target ??
      runtimeTargetForOwnerEnvironment(
        runtimeEnvironmentIdOrLocalUnlessTwin(useAppStore.getState(), seedWorkspace ?? '')
      )
  } catch (error) {
    options.onError?.()
    throw error
  }
  const key = options.deps?.signal
    ? undefined
    : historyChatOpenKey(source, executionHostIdForStructuredTarget(owner))
  let ownedIntent: ChatOpenIntent | undefined
  const intent = options.intent ?? (ownedIntent = watchChatOpenIntent(key))
  const pending = key === undefined ? undefined : activationsInFlight.get(key)
  if (pending?.current()) {
    ownedIntent?.stop()
    return pending.result
  }
  const { deps, stop: stopPickFence } = withChatOpenPickFence(options.deps ?? defaultDeps, source)
  const current = () =>
    options.current?.() !== false && deps.current?.() !== false && !intent.moved()
  let initialized = true
  const execute = async (): Promise<StructuredSessionOpenResult> => {
    if (!current()) {
      return { kind: 'superseded' }
    }
    if (options.initialize) {
      initialized = intent.navigate(options.initialize) !== false
    }
    return initialized
      ? executeDesktopStructuredSession(source, owner, { ...deps, current }, options)
      : {
          kind: 'failed' as const,
          failure: { reason: 'unreachable' as const, beforeEffects: true }
        }
  }
  const activation = (key === undefined ? execute() : Promise.resolve().then(execute))
    .then(
      (result) => {
        if (!current()) {
          return { kind: 'superseded' } as const
        }
        if (initialized) {
          options.present(result, owner)
        }
        return result
      },
      (error: unknown) => {
        options.onError?.()
        throw error
      }
    )
    .finally(() => {
      stopPickFence()
      ownedIntent?.stop()
      if (key !== undefined && activationsInFlight.get(key)?.result === activation) {
        activationsInFlight.delete(key)
      }
    })
  if (key !== undefined) {
    activationsInFlight.set(key, { current, result: activation })
  }
  return activation
}

export async function openExistingStructuredSession(
  structured: { workspaceId: string; sessionId: string },
  options: Omit<DesktopInteractionOptions, 'present'> & {
    present: (outcome: StructuredSessionOpenOutcome, result: StructuredSessionOpenResult) => void
  }
): Promise<StructuredSessionOpenOutcome> {
  const result = await openDesktopStructuredSessionInteraction(
    { kind: 'history', structuredSession: structured },
    { ...options, present: (value) => options.present(structuredSessionOpenOutcome(value), value) }
  )
  return structuredSessionOpenOutcome(result)
}

async function executeDesktopStructuredSession(
  source: StructuredSessionOpenSource,
  owner: RuntimeClientTarget,
  deps: StructuredSessionOpenAdapterDeps,
  options: Pick<DesktopInteractionOptions, 'locate' | 'onGroupMember' | 'beforeEffect'>
): Promise<StructuredSessionOpenResult> {
  const { locate, onGroupMember, beforeEffect } = options
  const allowed = async (): Promise<boolean> =>
    deps.current?.() !== false &&
    (beforeEffect === undefined || (await beforeEffect())) &&
    deps.current?.() !== false
  let minimumReceivedFrame: number | undefined
  const party = (method: 'orchestration.partyLocation' | 'orchestration.partyOpen') =>
    wrapLocateForBotGroupMember(
      async (address, messageIds) => {
        try {
          return await withStructuredSessionRestoreTimeout(
            callStructuredSessionParty(
              owner,
              method,
              address,
              messageIds,
              deps.signal ? { beforeSend: () => throwIfSignalAborted(deps.signal) } : undefined
            ),
            { signal: deps.signal }
          )
        } catch (error) {
          return structuredSessionOpenFailure(error)
        }
      },
      owner,
      onGroupMember
    )
  const baseLocate = locate ?? deps.locate
  return openStructuredAgentSession(source, {
    current: deps.current,
    locate: baseLocate
      ? wrapLocateForBotGroupMember(baseLocate, owner, onGroupMember)
      : party('orchestration.partyLocation'),
    ...(locate ? {} : { open: party('orchestration.partyOpen') }),
    tabs: (target) =>
      captureBotGroupMemberTarget(target, owner, onGroupMember) ? [] : deps.tabs(target, owner),
    activate: async (tab, target) =>
      (await allowed()) &&
      deps
        .tabs(target, owner)
        .some((row) => row.id === tab.id && row.sessionId === target.sessionId) &&
      deps.activate({ ...target, target: owner }),
    refresh: async (target) => {
      if (captureBotGroupMemberTarget(target, owner, onGroupMember)) {
        return
      }
      await deps.refresh(target, owner, {
        current: deps.current,
        signal: deps.signal,
        minimumReceivedFrame
      })
    },
    reveal: async (target) => {
      if (captureBotGroupMemberTarget(target, owner, onGroupMember)) {
        return { reason: 'unknown', beforeEffects: true }
      }
      if (!(await allowed())) {
        return { reason: 'unknown', beforeEffects: true }
      }
      const outcome = await deps.reveal({ ...target, target: owner })
      if (owner.kind === 'environment' && revealedChat(outcome)) {
        // A list already in flight before the reveal may predate the new tab.
        minimumReceivedFrame = nextReceivedSessionTabsFrame()
      }
      return typeof outcome === 'object'
        ? outcome
        : {
            reason: outcome === 'host-cannot-open' ? 'unsupported' : outcome,
            beforeEffects: outcome !== 'unreachable'
          }
    }
  })
}
