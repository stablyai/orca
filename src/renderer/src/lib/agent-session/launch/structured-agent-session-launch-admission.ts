import { terminalLaunchOpened } from './new-tab/launch-agent-in-new-tab-host-agents'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { parseExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { useAppStore } from '@/store/index'
import {
  adoptAgentSessionLaunchVerdict,
  type AgentSessionLaunchPlan
} from './routing/agent-session-launch-plan'
import {
  admitStructuredLaunchOnHost,
  type StructuredLaunchAdmission
} from '@/lib/agent-session/launch/structured-agent-session-host-admission'
import { holdEmptyWorkspaceDefaultSurfaceForLaunch } from '@/lib/workspace/activation/initial-surface/empty-workspace-default-surface-claims'
import {
  notifyExplicitChatFailure,
  notifyHostDeclined,
  notifyHostUnreachable
} from '@/lib/agent-session/launch/structured-agent-session-launch-admission-notices'
import { StructuredAgentSessionCreateRefusalError } from '@/lib/agent-session/launch/structured-agent-session-launch-errors'
import type {
  StructuredAgentLaunchHooks,
  StructuredAgentLaunchSettlement
} from './continuation/structured-agent-launch-settlement'
import type { StructuredPromptDeliveryResult } from '@/lib/agent-session/launch/structured-agent-session-launch-callers'
import type { LaunchAgentInNewTabArgs } from './new-tab/launch-agent-in-new-tab-args'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { toRuntimeWorktreeSelector } from '@/runtime/rpc/targets/runtime-worktree-selector'
import { readStructuredChatHostPermissionVerdict } from '@/runtime/native-chat/host-capabilities/structured-chat-host-permission'
import { notifyHostPermissionRefused } from '@/lib/agent-session/launch/structured-agent-session-launch-permission-notice'
import { readAgentInventoryForTarget } from '@/lib/agent-session/launch/inventory/agent-detection-target-inventory'
import type { WebRuntimeTerminalCreateOutcome } from '@/runtime/hosted-terminals/creation/terminal-create-contracts'
import { structuredLaunchTerminalFromOutcome } from './structured-launch-terminal-outcome'

export type AgentTerminalLaunchCompletion = {
  outcome: WebRuntimeTerminalCreateOutcome
  tabId?: string
}

/** What a host's "no" opens instead: the terminal the launch would have opened had it known. */
export type StructuredLaunchTerminal = {
  opened: boolean
  /** Why the terminal could not open, for the visible chat that presents it. */
  refusal?: string
  tabId?: string
  completion?: Promise<AgentTerminalLaunchCompletion>
  promptDeliveryResult?: Promise<StructuredPromptDeliveryResult>
}

/** A chat launch its owning host has not admitted yet. Nothing of it exists here until it does. */
export type HostAdmittedStructuredLaunch = {
  sessionId: null
  tab: null
  settlement: Promise<StructuredAgentLaunchSettlement>
  /** Settles from whichever surface received the prompt, or as a notified failure. */
  promptDeliveryResult?: Promise<StructuredPromptDeliveryResult>
  cancel: () => void
}

type AdmittedLaunch = {
  settlement: Promise<StructuredAgentLaunchSettlement>
  promptDeliveryResult?: Promise<StructuredPromptDeliveryResult>
  cancel: () => void
}

const DELIVERED: StructuredPromptDeliveryResult = { delivered: true, failureNotified: false }
const NOT_DELIVERED: StructuredPromptDeliveryResult = { delivered: false, failureNotified: false }
const NOT_DELIVERED_NOTIFIED: StructuredPromptDeliveryResult = {
  delivered: false,
  failureNotified: true
}

/** What the caller's own terminal launch would have carried beyond the plan's agent and prompt. */
export type DeclinedStructuredLaunchTerminalOptions = Pick<
  LaunchAgentInNewTabArgs,
  | 'agentArgs'
  | 'sessionOptionsYieldToAgentArgs'
  | 'launchPlatform'
  | 'launchSource'
  | 'initialCwd'
  | 'activate'
>

/** A caller with no terminal path of its own gets the one a new agent tab would open. */
export async function openDeclinedStructuredLaunchTerminal(args: {
  plan: AgentSessionLaunchPlan
  worktreeId: string
  targetGroupId?: string
  terminal?: DeclinedStructuredLaunchTerminalOptions
}): Promise<StructuredLaunchTerminal> {
  // Loaded late: the new-tab launcher begins these launches.
  const { launchAgentInNewTabWithOutcome } = await import('./new-tab/launch-agent-in-new-tab')
  return structuredLaunchTerminalFromOutcome(
    launchAgentInNewTabWithOutcome({
      ...args.terminal,
      // A terminal opened behind the visible chat leaves its refusal to that chat's notice.
      ...(args.terminal?.activate === false ? { presentsRefusal: true as const } : {}),
      agent: args.plan.agent,
      worktreeId: args.worktreeId,
      // The saved choice the chat would have seeded applies to its terminal as flags.
      ...(args.plan.launchOptions ? { sessionOptions: args.plan.launchOptions } : {}),
      ...(args.targetGroupId ? { groupId: args.targetGroupId } : {}),
      ...(args.terminal?.activate !== false && args.plan.prompt
        ? { prompt: args.plan.prompt }
        : {}),
      ...(args.plan.promptDelivery ? { promptDelivery: args.plan.promptDelivery } : {}),
      ...(args.plan.onPromptDelivered ? { onPromptDelivered: args.plan.onPromptDelivered } : {}),
      ...(args.plan.promptKeptByCaller ? { promptKeptByCaller: true as const } : {}),
      agentSessionLaunchPlan: adoptAgentSessionLaunchVerdict({
        route: 'terminal-tui',
        requestId: args.plan.requestId,
        agent: args.plan.agent,
        worktreeId: args.worktreeId
      })
    })
  )
}

function inventoryForDeclineHost(worktreeId: string, host: ExecutionHostId) {
  const parsed = parseExecutionHostId(host)
  return readAgentInventoryForTarget(
    useAppStore.getState(),
    parsed?.kind === 'ssh'
      ? { kind: 'ssh', connectionId: parsed.targetId }
      : parsed?.kind === 'runtime'
        ? { kind: 'runtime', environmentId: parsed.environmentId, worktreeId }
        : { kind: 'local', worktreeId }
  )
}

/** A declined chat falls back to its agent's terminal only where that CLI may be installed. */
export function declinedTerminalCanOpen(
  agent: TuiAgent,
  worktreeId: string,
  host: ExecutionHostId,
  opensCallerSurface?: true
): boolean {
  if (opensCallerSurface) {
    return true
  }
  const inventory = inventoryForDeclineHost(worktreeId, host)
  return inventory.state !== 'successful' || inventory.ids?.includes(agent) !== false
}

/** Whether the latest inventory confirms this agent's CLI is detected on the host right now. */
export function agentCliConfirmedDetected(
  agent: TuiAgent,
  worktreeId: string,
  host: ExecutionHostId
): boolean {
  return inventoryForDeclineHost(worktreeId, host).ids?.includes(agent) === true
}

/** Ask the executing host before creating tabs/records/prompts/focus intent. Admission opens chat; refusal uses caller terminal (resume without equivalent fails); unreachable server opens nothing. Local unable-to-answer/unresolvable opens chat for its own create to report. */
export function beginHostAdmittedStructuredLaunch(args: {
  plan: AgentSessionLaunchPlan & { agent: TuiAgent }
  hooks: StructuredAgentLaunchHooks
  worktreeId: string
  executionHostId: ExecutionHostId
  target: RuntimeClientTarget
  /** Commits the admitted chat: the local launch path, told which host admitted it and the saved
   *  selection that host said create will seed. */
  openAdmitted: (seedOptions?: Readonly<Record<string, string>>) => AdmittedLaunch | null
  /** Told which host declined, since where its terminal opens can depend on it. */
  onHostDeclined: (
    target: RuntimeClientTarget
  ) => Promise<StructuredLaunchTerminal> | StructuredLaunchTerminal
  /** `onHostDeclined` opens the caller's own surface (a shell), never the agent's CLI. */
  declinedOpensCallerSurface?: true
  /** The caller already asked the host whether another terminal runs the resumed conversation. */
  resumeWritersChecked?: true
}): HostAdmittedStructuredLaunch {
  const { plan } = args
  const paired = args.target.kind === 'environment'
  let cancelled = false
  let admitted: AdmittedLaunch | null = null
  const isCancelled = (): boolean => cancelled || args.hooks.signal?.aborted === true
  let resolveDelivery: (result: StructuredPromptDeliveryResult) => void = () => undefined
  const deliversPrompt = Boolean(plan.prompt?.trim() || plan.promptAttachments?.length)
  const promptDeliveryResult = deliversPrompt
    ? new Promise<StructuredPromptDeliveryResult>((resolve) => {
        resolveDelivery = resolve
      })
    : undefined
  // Notifies for an explicit chat that carries a prompt (one without opens before its host answers,
  // and its chat says why) or a default agent with no CLI to fall back to.
  const failBeforeSurface = (
    error: unknown,
    reason?: string,
    notify = plan.requestedSurface === 'chat'
  ): StructuredAgentLaunchSettlement => {
    if (notify && !admitted) {
      notifyExplicitChatFailure(plan.agent, reason, args.worktreeId)
      resolveDelivery(NOT_DELIVERED_NOTIFIED)
      return { kind: 'failed', error, notified: true }
    }
    resolveDelivery(NOT_DELIVERED)
    return { kind: 'failed', error }
  }
  // Released once the surface that answers the launch has opened, or nothing will.
  const releaseHold = holdEmptyWorkspaceDefaultSurfaceForLaunch(args.worktreeId)
  const settlement = (async (): Promise<StructuredAgentLaunchSettlement> => {
    try {
      const asked = await admitStructuredLaunchOnHost(
        args.target,
        toRuntimeWorktreeSelector(args.worktreeId),
        plan.agent,
        plan.resumeFrom && !args.resumeWritersChecked
          ? { providerSessionId: plan.resumeFrom.providerSessionId }
          : undefined
      )
      if (isCancelled()) {
        resolveDelivery(NOT_DELIVERED)
        return { kind: 'cancelled', sessionId: null }
      }
      if (asked.kind === 'refused') {
        const { code } = asked.refusal
        // Nothing opened, so the caller's report of this failure is its one notice.
        return failBeforeSurface(
          new StructuredAgentSessionCreateRefusalError(code, code, asked.refusal),
          undefined,
          false
        )
      }
      // Unresolvable servers keep terminal fallback; local unable-to-answer can safely defer reporting to chat create.
      const admission: StructuredLaunchAdmission =
        asked.kind !== 'workspace-unresolved'
          ? asked
          : paired
            ? { kind: 'declined' }
            : { kind: 'unreachable' }
      if (admission.kind === 'unreachable' && paired) {
        notifyHostUnreachable(plan.agent, args.executionHostId)
        resolveDelivery({ delivered: false, failureNotified: true })
        return {
          kind: 'failed',
          error: new Error('structured chat host unreachable'),
          notified: true
        }
      }
      if (admission.kind === 'declined') {
        const noCli = !declinedTerminalCanOpen(
          plan.agent,
          args.worktreeId,
          args.executionHostId,
          args.declinedOpensCallerSurface
        )
        const unconfirmedFallback =
          plan.declinedFallbackRequiresDetectedCli === true &&
          !args.declinedOpensCallerSurface &&
          !agentCliConfirmedDetected(plan.agent, args.worktreeId, args.executionHostId)
        if (
          plan.resumeFrom ||
          plan.forkFrom ||
          plan.requestedSurface === 'chat' ||
          noCli ||
          unconfirmedFallback
        ) {
          return failBeforeSurface(
            new StructuredAgentSessionCreateRefusalError('structured_agent_session_unsupported'),
            admission.reason,
            plan.requestedSurface === 'chat' || noCli || unconfirmedFallback
          )
        }
        const terminal = await args.onHostDeclined(args.target)
        const opened = await terminalLaunchOpened(terminal)
        if (paired && opened) {
          notifyHostDeclined(plan.agent)
        }
        const delivery = terminal.promptDeliveryResult ?? (opened ? DELIVERED : NOT_DELIVERED)
        void Promise.resolve(delivery).then(resolveDelivery, () => resolveDelivery(NOT_DELIVERED))
        return opened ? { kind: 'terminal' } : { kind: 'cancelled', sessionId: null }
      }
      // A host that would run the chat with more access than asked for gets nothing to start.
      const permission = paired
        ? await readStructuredChatHostPermissionVerdict(args.target, plan.agent)
        : { kind: 'allowed' as const }
      if (isCancelled()) {
        resolveDelivery(NOT_DELIVERED)
        return { kind: 'cancelled', sessionId: null }
      }
      if (permission.kind !== 'allowed') {
        if (permission.kind === 'unreachable') {
          notifyHostUnreachable(plan.agent, args.executionHostId)
        } else {
          notifyHostPermissionRefused(plan.agent, permission.kind)
        }
        resolveDelivery({ delivered: false, failureNotified: true })
        return {
          kind: 'failed',
          error: new Error('structured chat host runs with more access than asked for'),
          notified: true
        }
      }
      admitted = args.openAdmitted(
        admission.kind === 'admitted' ? admission.seedOptions : undefined
      )
      if (!admitted) {
        resolveDelivery(NOT_DELIVERED)
        return { kind: 'cancelled', sessionId: null }
      }
      void (admitted.promptDeliveryResult ?? Promise.resolve(DELIVERED)).then(resolveDelivery, () =>
        resolveDelivery(NOT_DELIVERED)
      )
      // oxlint-disable-next-line typescript/return-await -- the hold covers opening the admitted surface, not its settlement
      return admitted.settlement
    } finally {
      releaseHold()
    }
  })().catch(failBeforeSurface)
  return {
    sessionId: null,
    tab: null,
    settlement,
    ...(promptDeliveryResult ? { promptDeliveryResult } : {}),
    cancel: () => {
      cancelled = true
      admitted?.cancel()
    }
  }
}
