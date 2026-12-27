import { structuredAgentSessionHostTabId } from '#shared/agent-session/view/structured-agent-session-host-tab-id'
import {
  currentWindowKey,
  ownerWindowKeyOfAgentSession,
  workspaceRefForRenderer
} from '../../workspace/ownership/window-ownership-client'
import {
  openStructuredAgentSession,
  structuredSessionOpenFailure,
  type StructuredSessionOpenSource,
  type StructuredSessionOpenResult,
  type StructuredSessionOpenDeps,
  type StructuredSessionOpenInventoryRecheck,
  type StructuredSessionOpenTarget,
  type StructuredSessionOpenTab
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
  refreshLocalStructuredSessionTab,
  refreshPairedStructuredSessionTab,
  revealStructuredSession,
  type StructuredSessionInventoryReadOptions,
  type StructuredSessionRevealOutcome,
  withStructuredSessionRestoreTimeout
} from './structured-session-restore'
import { pairedBotThreadRecovery, revealedChat } from './paired-bot-thread-recovery'
import { nextReceivedSessionTabsFrame } from '@/runtime/web-session-tabs-sync/state'
import { historyChatOpenKey, watchChatOpenIntent } from './chat-open-intent'
import { withChatOpenPickFence } from './chat-open-still-wanted'

export type StructuredSessionOpenAdapterDeps = {
  activate: typeof activateStructuredAgentSessionById
  locate?: StructuredSessionOpenDeps['locate']
  tabs: (
    target: { sessionId: string; worktreeId: string },
    owner: RuntimeClientTarget
  ) => readonly StructuredSessionOpenTab[]
  refresh: (
    target: StructuredSessionOpenTarget,
    owner: RuntimeClientTarget,
    options: StructuredSessionInventoryReadOptions
  ) => Promise<void>
  reveal: (target: {
    worktreeId: string
    sessionId: string
    target?: RuntimeClientTarget
  }) => Promise<StructuredSessionRevealOutcome | StructuredSessionOpenInventoryRecheck>
  current?: () => boolean
  signal?: AbortSignal
}

export const defaultDeps: StructuredSessionOpenAdapterDeps = {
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
      : refreshLocalStructuredSessionTab(worktreeId))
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
  current?: () => boolean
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
  const intent = options.current ? undefined : watchChatOpenIntent(key)
  const pending = key === undefined ? undefined : activationsInFlight.get(key)
  if (pending?.current()) {
    intent?.stop()
    return pending.result
  }
  const { deps, stop: stopPickFence } = withChatOpenPickFence(options.deps ?? defaultDeps, source)
  const current = () =>
    options.current?.() !== false && deps.current?.() !== false && !intent?.moved()
  let initialized = true
  const execute = async (): Promise<StructuredSessionOpenResult> => {
    if (!current()) {
      return { kind: 'superseded' }
    }
    if (options.initialize) {
      initialized = (intent ? intent.navigate(options.initialize) : options.initialize()) !== false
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
      intent?.stop()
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

export function sessionOpensInAnotherWindow(
  target: StructuredSessionOpenTarget,
  owner: RuntimeClientTarget
): boolean {
  return (
    owner.kind === 'local' &&
    typeof window !== 'undefined' &&
    typeof window.api?.ownership?.select === 'function' &&
    ownerWindowKeyOfAgentSession(target.worktreeId, target.sessionId) !== currentWindowKey()
  )
}

async function executeDesktopStructuredSession(
  source: StructuredSessionOpenSource,
  owner: RuntimeClientTarget,
  deps: StructuredSessionOpenAdapterDeps,
  options: Pick<DesktopInteractionOptions, 'locate' | 'onGroupMember'>
): Promise<StructuredSessionOpenResult> {
  const { locate, onGroupMember } = options
  let revealed: StructuredSessionOpenTarget | null = null
  const revealedElsewhere = (target: StructuredSessionOpenTarget) =>
    revealed?.sessionId === target.sessionId &&
    revealed.worktreeId === target.worktreeId &&
    sessionOpensInAnotherWindow(target, owner)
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
    tabs: (target) => {
      if (captureBotGroupMemberTarget(target, owner, onGroupMember)) {
        return []
      }
      // Only a successful reveal proves a tab exists outside this window's inventory.
      if (revealedElsewhere(target)) {
        return [
          { id: structuredAgentSessionHostTabId(target.sessionId), sessionId: target.sessionId }
        ]
      }
      return deps.tabs(target, owner)
    },
    activate: async (tab, target) => {
      if (sessionOpensInAnotherWindow(target, owner)) {
        const selected = await window.api.ownership?.select(
          workspaceRefForRenderer(target.worktreeId),
          {
            focus: true,
            tabId: structuredAgentSessionHostTabId(target.sessionId)
          }
        )
        return selected?.ok === true
      }
      return (
        deps
          .tabs(target, owner)
          .some((row) => row.id === tab.id && row.sessionId === target.sessionId) &&
        deps.activate({ ...target, target: owner })
      )
    },
    refresh: async (target) => {
      if (captureBotGroupMemberTarget(target, owner, onGroupMember)) {
        return
      }
      if (revealedElsewhere(target)) {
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
      const outcome = await deps.reveal({ ...target, target: owner })
      revealed = revealedChat(outcome)
      if (owner.kind === 'environment' && revealed) {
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
