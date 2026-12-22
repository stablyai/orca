import { structuredAgentSessionCreateParams } from '../../../../../shared/agent-session/lifecycle/operations/structured-agent-session-create'
import { createOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address'
import type {
  StructuredAgentSessionCreateParams,
  StructuredAgentSessionFirstMessage,
  StructuredAgentSessionForkSource,
  StructuredAgentSessionResumeSource
} from '../../../../../shared/agent-session/lifecycle/operations/structured-agent-session-create'
import { createStructuredAgentSessionOperationId } from '../../../../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { structuredLaunchSeedOptions } from '../../../../../shared/native-chat/input/session-options/native-chat-session-option-defaults'
import { toRuntimeWorktreeSelector } from '@/runtime/rpc/targets/runtime-worktree-selector'
import { useAppStore } from '@/store/index'
import {
  recordWebSessionFocusIntent,
  resolveWebSessionVisibleTabId
} from '@/runtime/web-session-tabs-sync/navigation/web-session-focus-intent'
import {
  resolveStructuredAgentSessionOwner,
  structuredAgentSessionFocusOwner,
  structuredAgentSessionTargetForHost
} from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import { StructuredAgentSessionOwnerUnresolvedError } from '@/lib/agent-session/launch/structured-agent-session-launch-errors'
import type { StructuredAgentSessionCreateGate } from '@/lib/agent-session/launch/structured-agent-session-launch-errors'
import './structured-agent-session-launch-abandon'
import './structured-agent-session-launch-create-call'
import type { StructuredLaunchSurfaceAddress } from './structured-agent-session-launch-record'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import {
  AGENT_PROFILE_OPTION_ID,
  supportsAgentProfileChat
} from '../../../../../shared/agent-launch/profiles/agent-profiles'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'

export type StructuredAgentSessionLaunchIntent = {
  sessionId: string
  worktreeId: string
  /** Fix/persist execution host when launch begins; same workspace IDs on other hosts must never alter ownership. */
  executionHostId: ExecutionHostId
  target: RuntimeClientTarget
  agent: TuiAgent
  params: StructuredAgentSessionCreateParams
  sendSelectionSupport?: boolean
  /** Client-only admission requirement; reacquired from the child after reload. */
  forkRequiresInheritedOriginal?: boolean
  sendSkillsSupport?: boolean
  createMessageSupport?: boolean
  createPrepared?: true
  prepareCreate?: (hostTakesExplicitOptions: boolean) => void
  beforeCreate?: () => boolean
  createAfter?: Promise<StructuredAgentSessionCreateGate>
  surfaceAddress?: StructuredLaunchSurfaceAddress
  /** The saved selection create seeds, read when the intent is built. */
  explicitLaunchOptions?: Readonly<Record<string, string>>
  seedOptions?: Readonly<Record<string, string>>
}

type LaunchSeed = Readonly<Record<string, string>> | undefined
type ProfileSeedOwner = Pick<
  StructuredAgentSessionLaunchIntent,
  'agent' | 'explicitLaunchOptions'
> & {
  params: Pick<StructuredAgentSessionLaunchIntent['params'], 'resumeFrom' | 'forkFrom'>
}

/** A Codex profile names its own model and effort, so the Settings ones never seed its chat; a model
 *  or effort picked for the launch is explicit input and stays. */
export function profileLaunchSeed(intent: ProfileSeedOwner, seed: LaunchSeed): LaunchSeed {
  if (
    !seed ||
    !supportsAgentProfileChat(intent.agent) ||
    intent.params.forkFrom ||
    intent.explicitLaunchOptions?.[AGENT_PROFILE_OPTION_ID] === undefined
  ) {
    return seed
  }
  const {
    model: _model,
    effort: _effort,
    fastMode: _fastMode,
    serviceTier: _serviceTier,
    ...rest
  } = seed
  return Object.keys(rest).length > 0 ? rest : undefined
}

/** Seed local saved selection for local chats; paired hosts report their own admitted seed, absent on older servers. */
function launchSeedOptions(
  state: ReturnType<typeof useAppStore.getState>,
  owner: Pick<StructuredAgentSessionLaunchIntent, 'target'>,
  agent: TuiAgent,
  hostSeedOptions: LaunchSeed,
  resumeFrom?: StructuredAgentSessionResumeSource,
  explicitLaunchOptions?: Readonly<Record<string, string>>
): { seedOptions?: Readonly<Record<string, string>> } {
  const seedOptions = profileLaunchSeed(
    { agent, explicitLaunchOptions, params: resumeFrom ? { resumeFrom } : {} },
    owner.target.kind === 'local'
      ? structuredLaunchSeedOptions(
          resumeFrom ? { ...state.settings, agentLaunchChoices: undefined } : state.settings,
          agent,
          resumeFrom ? 'configured' : 'chat'
        )
      : resumeFrom
        ? undefined
        : hostSeedOptions
  )
  return seedOptions ? { seedOptions } : {}
}

function structuredAgentSessionOwnerTarget(
  worktreeId: string,
  executionHostId: ExecutionHostId | null
): { executionHostId: ExecutionHostId; target: RuntimeClientTarget } {
  const target = structuredAgentSessionTargetForHost(executionHostId)
  if (!executionHostId || !target) {
    throw new StructuredAgentSessionOwnerUnresolvedError(worktreeId)
  }
  return { executionHostId, target }
}

/** Use routed executionHostId or require exactly one catalog owner; never choose a launch host by fallback. */
export function createStructuredAgentSessionLaunchIntent(
  worktreeId: string,
  agent: TuiAgent,
  executionHostId?: ExecutionHostId,
  resumeFrom?: StructuredAgentSessionResumeSource,
  hostSeedOptions?: LaunchSeed,
  activate = true,
  forkFrom?: StructuredAgentSessionForkSource,
  explicitLaunchOptions?: Readonly<Record<string, string>>
): StructuredAgentSessionLaunchIntent {
  const owner = structuredAgentSessionOwnerTarget(
    worktreeId,
    executionHostId ?? resolveStructuredAgentSessionOwner(useAppStore.getState(), worktreeId)
  )
  const sessionId = createOrcaSessionId(createNonSecureContextUuid)
  if (activate) {
    recordWebSessionFocusIntent(
      structuredAgentSessionFocusOwner(owner.target),
      worktreeId,
      `agent-session:${sessionId}`,
      undefined,
      resolveWebSessionVisibleTabId(useAppStore.getState(), worktreeId)
    )
  }
  return buildStructuredAgentSessionLaunchIntent(
    worktreeId,
    owner,
    agent,
    sessionId,
    resumeFrom,
    hostSeedOptions,
    forkFrom,
    // New chats keep the legacy id until pane keys address the tab by its own id.
    undefined,
    explicitLaunchOptions
  )
}

function buildStructuredAgentSessionLaunchIntent(
  worktreeId: string,
  owner: Pick<StructuredAgentSessionLaunchIntent, 'executionHostId' | 'target'>,
  agent: TuiAgent,
  sessionId: string,
  resumeFrom: StructuredAgentSessionResumeSource | undefined,
  hostSeedOptions: LaunchSeed,
  forkFrom: StructuredAgentSessionForkSource | undefined,
  tabId: string | undefined,
  explicitLaunchOptions: Readonly<Record<string, string>> | undefined
): StructuredAgentSessionLaunchIntent {
  const state = useAppStore.getState()
  const intent = {
    sessionId,
    worktreeId,
    executionHostId: owner.executionHostId,
    target: owner.target,
    agent,
    // A fork inherits its source's options.
    ...(explicitLaunchOptions && !forkFrom ? { explicitLaunchOptions } : {}),
    params: structuredAgentSessionCreateParams({
      sessionId,
      worktree: toRuntimeWorktreeSelector(worktreeId),
      agent,
      ...(resumeFrom ? { resumeFrom } : {}),
      ...(forkFrom ? { forkFrom } : {}),
      ...(tabId ? { tabId } : {}),
      randomUuid: createNonSecureContextUuid
    })
  }
  return forkFrom
    ? intent
    : {
        ...intent,
        ...launchSeedOptions(
          state,
          owner,
          agent,
          hostSeedOptions,
          resumeFrom,
          explicitLaunchOptions
        )
      }
}

/** A definitive refusal consumed its operation id, but the provisional tab still owns its session. */
export function retryStructuredAgentSessionLaunchIntent(
  intent: StructuredAgentSessionLaunchIntent,
  retainOpening = false,
  /** Starts a new conversation instead of resuming one the agent never saved. */
  fresh = false
): StructuredAgentSessionLaunchIntent {
  if (retainOpening) {
    const { beforeCreate: _beforeCreate, createAfter: _createAfter, ...retained } = intent
    return {
      ...retained,
      params: {
        ...intent.params,
        envelope: {
          ...intent.params.envelope,
          clientOperationId: createStructuredAgentSessionOperationId(createNonSecureContextUuid)
        }
      }
    }
  }
  return {
    ...buildStructuredAgentSessionLaunchIntent(
      intent.worktreeId,
      intent,
      intent.agent,
      intent.sessionId,
      fresh ? undefined : intent.params.resumeFrom,
      intent.seedOptions,
      intent.params.forkFrom,
      intent.params.tabId,
      intent.explicitLaunchOptions
    ),
    forkRequiresInheritedOriginal: intent.forkRequiresInheritedOriginal
  }
}

export function restoreStructuredAgentSessionLaunchIntent(args: {
  worktreeId: string
  executionHostId: ExecutionHostId
  sessionId: string
  agent: TuiAgent
  clientOperationId: string
  payloadFingerprint: string
  expectedRuntimeFence: number | null
  resumeFrom?: StructuredAgentSessionResumeSource
  forkFrom?: StructuredAgentSessionForkSource
  /** The chat tab's id the recorded create carries, when it names one. */
  tabId?: string
  /** A paired server's seed, kept with the launch so a reload shows what create runs. */
  explicitLaunchOptions?: Readonly<Record<string, string>>
  seedOptions?: Readonly<Record<string, string>>
  firstMessage?: StructuredAgentSessionFirstMessage
  optionsMode?: 'replace-model-selection'
  options?: Readonly<Record<string, string>>
  sendSelectionSupport?: boolean
  createMessageSupport?: boolean
}): StructuredAgentSessionLaunchIntent {
  const state = useAppStore.getState()
  const { target } = structuredAgentSessionOwnerTarget(args.worktreeId, args.executionHostId)
  return {
    sessionId: args.sessionId,
    worktreeId: args.worktreeId,
    executionHostId: args.executionHostId,
    target,
    agent: args.agent,
    params: {
      envelope: {
        sessionId: args.sessionId,
        clientOperationId: args.clientOperationId,
        expectedRuntimeFence: args.expectedRuntimeFence,
        payloadFingerprint: args.payloadFingerprint
      },
      worktree: toRuntimeWorktreeSelector(args.worktreeId),
      agent: args.agent,
      ...(args.resumeFrom ? { resumeFrom: args.resumeFrom } : {}),
      ...(args.forkFrom ? { forkFrom: args.forkFrom } : {}),
      ...(args.tabId ? { tabId: args.tabId } : {}),
      ...(args.firstMessage ? { firstMessage: args.firstMessage } : {}),
      ...(args.optionsMode ? { optionsMode: args.optionsMode } : {}),
      ...(args.options ? { options: args.options } : {})
    },
    ...(args.createMessageSupport === undefined
      ? {}
      : { createMessageSupport: args.createMessageSupport }),
    ...(args.createMessageSupport === undefined ? {} : { createPrepared: true as const }),
    ...(args.explicitLaunchOptions ? { explicitLaunchOptions: args.explicitLaunchOptions } : {}),
    ...(args.forkFrom
      ? {}
      : args.createMessageSupport !== undefined
        ? args.seedOptions
          ? { seedOptions: args.seedOptions }
          : {}
        : launchSeedOptions(
            state,
            { target },
            args.agent,
            args.seedOptions,
            args.resumeFrom,
            args.explicitLaunchOptions
          ))
  }
}
