import { readNativeChatComposerDraft } from '@/components/native-chat/drafts/native-chat-composer-draft-store'
import { structuredAgentSessionDraftScopeKey } from '@/components/native-chat/drafts/native-chat-draft-scope'
import { nativeChatDraftPositions } from '@/components/native-chat/drafts/native-chat-composer-draft-memory'
import { structuredLaunchSlotTabId } from './launch/structured-agent-session-launch-slot'
import { afterPendingTab } from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import type { NativeChatComposerFocusIntent } from '@/components/native-chat/composer/focus/native-chat-composer-focus-intent'
import type {
  AgentSessionLaunchPlan,
  AgentSessionLaunchTarget
} from './launch/routing/agent-session-launch-plan'
import type {
  StructuredAgentLaunchHandle,
  StructuredAgentLaunchHooks
} from './launch/continuation/structured-agent-launch-settlement'
import { useAppStore } from '@/store/index'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import {
  beginHostAdmittedStructuredLaunch,
  type DeclinedStructuredLaunchTerminalOptions,
  type HostAdmittedStructuredLaunch,
  type StructuredLaunchTerminal
} from '@/lib/agent-session/launch/structured-agent-session-launch-admission'
import {
  resolveStructuredAgentSessionOwner,
  structuredAgentSessionTargetForHost
} from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  openTerminalForDeclinedChat,
  openDeclinedTerminal,
  opensAtAction
} from './launch/structured-agent-session-action-launch'
import { holdEmptyWorkspaceDefaultSurfaceForLaunch } from '../workspace/activation/initial-surface/empty-workspace-default-surface-claims'
import type { OpenedAgentSessionTab } from './launch/pane/structured-agent-session-tab-open-through-layout-owner'
import {
  captureStructuredLaunchSurfaceAddress,
  openStructuredAgentSessionProvisionalTab
} from './launch/structured-agent-session-launch-surface'

type LocalProvisionalLaunch = StructuredAgentLaunchHandle & { tab: OpenedAgentSessionTab }

export type StructuredAgentSessionProvisionalLaunch =
  | LocalProvisionalLaunch
  | HostAdmittedStructuredLaunch
  | (StructuredAgentLaunchHandle & { tab: null })

export function structuredLaunchOwner(
  plan: Pick<AgentSessionLaunchPlan, 'route' | 'executionHostId'>,
  worktreeId: string,
  target?: AgentSessionLaunchTarget
): { executionHostId: ExecutionHostId; target: RuntimeClientTarget } | null {
  if (plan.route !== 'structured-native-chat') {
    return null
  }
  const executionHostId =
    target?.executionHostId ??
    plan.executionHostId ??
    resolveStructuredAgentSessionOwner(useAppStore.getState(), worktreeId)
  const hostTarget = structuredAgentSessionTargetForHost(executionHostId)
  return executionHostId && hostTarget ? { executionHostId, target: hostTarget } : null
}

/** Only a launch that takes the user to its chat may ask host publication to select it. */
function launchHooks(args: ProvisionalLaunchArgs): StructuredAgentLaunchHooks {
  return args.activate === false ? { ...args.hooks, activate: false } : args.hooks
}

export type ProvisionalLaunchArgs = {
  plan: AgentSessionLaunchPlan
  hooks: StructuredAgentLaunchHooks
  focusIntent?: NativeChatComposerFocusIntent
  target?: AgentSessionLaunchTarget
  targetGroupId?: string
  afterTabId?: string
  activate?: boolean
  /** The Setup tab this launch's create opened while the chat waited for the host. */
  setupTabId?: string
  /** Identity-only resumes publish on commit; unknown outcomes keep their recovery tab. */
  deferPublication?: true
  /** Allow workspace reveal before host acquisition, when the launch has no session ID or owned chat tab yet. */
  beforeOpen?: (sessionId?: string) => boolean | void
  /** Pure predicate rechecked after async host admission; false skips publishing the provisional tab. */
  canOpenAdmitted?: () => boolean
  /** The published tab, or null when the layout owner refuses or the launch ends without a chat. */
  onTabOpenSettled?: (tabId: string | null, reason?: 'layout-refused') => void
  /** The terminal the host's "no" opens; a caller without one gets a new agent tab's. */
  onHostDeclined?: (
    target: RuntimeClientTarget,
    activate?: false
  ) => Promise<StructuredLaunchTerminal> | StructuredLaunchTerminal
  /** What that default terminal carries from the caller, e.g. a recipe's saved CLI arguments. */
  declinedTerminal?: DeclinedStructuredLaunchTerminalOptions
  /** `onHostDeclined` opens a surface of the caller's own (a shell) rather than the agent's CLI. */
  declinedOpensCallerSurface?: true
  /** The caller already asked the host whether another terminal runs the resumed conversation. */
  resumeWritersChecked?: true
}

export function beginStructuredAgentSessionProvisionalLaunch(
  args: ProvisionalLaunchArgs
): StructuredAgentSessionProvisionalLaunch | null {
  const focusIntent = args.focusIntent
  if (args.activate === false) {
    focusIntent?.cancel()
  }
  const worktreeId = args.target?.worktreeId ?? args.plan.worktreeId
  let tabOpened = false
  const settleWithoutTab = (): void => {
    if (!tabOpened) {
      focusIntent?.cancel()
      args.onTabOpenSettled?.(null)
    }
  }
  const open = (
    launch: ReturnType<typeof beginLocalProvisionalLaunch>
  ): ReturnType<typeof beginLocalProvisionalLaunch> => {
    if (launch?.tab) {
      tabOpened = true
      if (args.activate !== false) {
        focusIntent?.request(launch.tab.id)
      }
    } else if (!launch) {
      settleWithoutTab()
    }
    return launch
  }
  try {
    const owner = worktreeId ? structuredLaunchOwner(args.plan, worktreeId, args.target) : null
    if (owner && worktreeId && !args.deferPublication && args.beforeOpen?.() === false) {
      settleWithoutTab()
      return null
    }
    if (!owner || !worktreeId) {
      return open(beginLocalProvisionalLaunch(args))
    }
    if (opensAtAction(args)) {
      const launch = open(
        beginLocalProvisionalLaunch({
          ...args,
          hooks: { ...args.hooks, activate: false },
          target: { ...args.target, worktreeId, executionHostId: owner.executionHostId },
          beforeOpen: undefined
        })
      )
      if (!launch || launch.tab === null) {
        return launch
      }
      const tab = launch.tab
      return {
        ...launch,
        settlement: launch.settlement.then((settlement) =>
          openTerminalForDeclinedChat(args, worktreeId, owner, tab, settlement)
        )
      }
    }
    if (args.deferPublication && !args.target?.surfaceAddress) {
      args = {
        ...args,
        target: {
          ...args.target,
          surfaceAddress: captureStructuredLaunchSurfaceAddress(worktreeId, args.targetGroupId)
        }
      }
    }
    const launch = beginHostAdmittedStructuredLaunch({
      plan: args.plan,
      hooks: args.hooks,
      worktreeId,
      executionHostId: owner.executionHostId,
      target: owner.target,
      openAdmitted: (seedOptions) =>
        args.canOpenAdmitted?.() === false
          ? open(null)
          : open(
              beginLocalProvisionalLaunch({
                ...args,
                target: {
                  ...args.target,
                  worktreeId,
                  executionHostId: owner.executionHostId,
                  ...(seedOptions ? { seedOptions } : {})
                },
                beforeOpen: undefined
              })
            ),
      onHostDeclined: (target) => openDeclinedTerminal(args, worktreeId, target),
      ...(args.declinedOpensCallerSurface ? { declinedOpensCallerSurface: true as const } : {}),
      ...(args.resumeWritersChecked ? { resumeWritersChecked: true as const } : {})
    })
    void launch.settlement.then(settleWithoutTab, settleWithoutTab)
    return launch
  } catch (error) {
    settleWithoutTab()
    throw error
  }
}

function beginLocalProvisionalLaunch(
  args: ProvisionalLaunchArgs
): LocalProvisionalLaunch | (StructuredAgentLaunchHandle & { tab: null }) | null {
  if (args.deferPublication) {
    return beginDeferredPublication(args)
  }
  const handle = args.plan.begin(launchHooks(args), args.target)
  if (!handle) {
    return null
  }
  const worktreeId = args.target?.worktreeId ?? args.plan.worktreeId
  if (!worktreeId) {
    throw new Error('A provisional structured launch needs its workspace.')
  }
  const draft = readNativeChatComposerDraft(structuredAgentSessionDraftScopeKey(handle.sessionId))
  const position = nativeChatDraftPositions.get(draft)
  const retirePosition = (target = structuredLaunchSlotTabId(handle.sessionId)) => {
    if (position?.at === 'end' && position.target === target) {
      position.pending = false
    }
  }
  try {
    if (args.beforeOpen?.(handle.sessionId) === false) {
      retirePosition()
      handle.cancel()
      return null
    }
    const tab = openStructuredAgentSessionProvisionalTab({
      worktreeId,
      executionHostId: handle.executionHostId,
      sessionId: handle.sessionId,
      agent: args.plan.agent,
      ...(args.targetGroupId ? { targetGroupId: args.targetGroupId } : {}),
      ...(args.afterTabId ? { afterTabId: args.afterTabId } : {}),
      ...(args.activate !== undefined ? { activate: args.activate } : {})
    })
    afterPendingTab(tab.id, (shown) => {
      if (!shown || !useAppStore.getState().getTab(shown)) {
        retirePosition(tab.id)
      }
      if (shown === null) {
        handle.cancel()
        args.onTabOpenSettled?.(null, 'layout-refused')
      } else {
        if (args.setupTabId) {
          placeChatBeforeSetup(worktreeId, shown, args.setupTabId)
        }
        args.onTabOpenSettled?.(shown)
      }
    })
    return { ...handle, tab }
  } catch (error) {
    retirePosition()
    // Why: a launch without its owning surface would strand a late publication.
    handle.cancel()
    throw error
  }
}

/** Only while the new workspace holds just these two and nobody has pinned or looked at Setup. */
function placeChatBeforeSetup(worktreeId: string, chatId: string, setupTabId: string): void {
  const state = useAppStore.getState()
  const setup = state.unifiedTabsByWorktree[worktreeId]?.find((tab) => tab.id === setupTabId)
  const groups = state.groupsByWorktree[worktreeId] ?? []
  const [first, second, ...others] = groups[0]?.tabOrder ?? []
  if (
    !setup ||
    setup.isPinned ||
    setup.lastFocusedAt !== undefined ||
    groups.length !== 1 ||
    first !== setupTabId ||
    second !== chatId ||
    others.length > 0
  ) {
    return
  }
  state.reorderUnifiedTabs(groups[0].id, [chatId, setupTabId], { recordInteraction: false })
  // A background create leaves Setup selected; opening the workspace should show the chat.
  if (state.activeWorktreeId !== worktreeId) {
    state.activateTab(chatId, { worktreeId, recordFocus: false })
    state.setActiveTabType('agent-session', worktreeId)
  }
}

function beginDeferredPublication(
  args: ProvisionalLaunchArgs
): (StructuredAgentLaunchHandle & { tab: null }) | null {
  const worktreeId = args.target?.worktreeId ?? args.plan.worktreeId
  if (!worktreeId || (!args.plan.resumeFrom && !args.plan.forkFrom) || args.plan.prompt) {
    throw new Error('Deferred publication requires an identity-only resume or fork.')
  }
  const releaseHold = holdEmptyWorkspaceDefaultSurfaceForLaunch(worktreeId)
  let handle: StructuredAgentLaunchHandle | null
  try {
    handle = args.plan.begin(launchHooks(args), args.target)
  } catch (error) {
    releaseHold()
    throw error
  }
  if (!handle) {
    releaseHold()
    return null
  }
  return {
    ...handle,
    tab: null,
    settlement: handle.settlement.finally(releaseHold)
  }
}
