import type { StructuredAgentId } from '../../../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { AgentSessionAttachParams } from '../../../../../native-chat/agent-session-wire/acquisition/structured-agent-session-attach'
import type { StructuredAgentSessionCreateOptions } from '../../../../../native-chat/agent-session-wire/acquisition/structured-agent-session-create'
import type { StructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../../../../../../shared/agent-launch/permissions/agent-chat-permission-mode-option-id'
import { seededPermissionMode } from '../../../../../../shared/native-chat/input/session-options/native-chat-session-option-defaults'
import { resolveSidePanelCreateOptions } from '../../../../../native-chat/agent-session-wire/operations/structured-agent-session-side-panel-context'
import { computeAgentSessionPayloadFingerprint } from '../../../../../../shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'
import type { AgentSessionMutationEnvelope } from '../../../../../../shared/agent-session/agent-session-wire'
import type {
  StructuredAgentSessionResumeSource,
  StructuredAgentSessionFirstMessage
} from '../../../../../../shared/agent-session/lifecycle/operations/structured-agent-session-create'

export type PreparedStructuredAgentSessionCreate = {
  host: StructuredAgentSessionHost
  attachParams: AgentSessionAttachParams
  hostLaunchDirectory?: string
  catalogModels?: StructuredAgentSessionCreateOptions['catalogModels']
  /** Null when the caller supplied its own location; only a resolved worktree publishes a tab. */
  tab: { workspaceId: string; agent: StructuredAgentId } | null
  /** Absent for older clients and provider-dependent in-process callers. */
  atRest?: StructuredAgentSessionCreateOptions
}

/** New creates keep the immutable client intent in the ledger; legacy creates keep attach identity. */
export function structuredAgentSessionCreateIntentFingerprint(params: {
  envelope: AgentSessionMutationEnvelope
  worktree: string
  agent: string
  forkFrom?: { sessionId: string; throughItemId: string }
  resumeFrom?: StructuredAgentSessionResumeSource
  sidePanelOf?: { parentSessionId: string }
  tabId?: string
  firstMessage?: StructuredAgentSessionFirstMessage
  optionsMode?: 'replace-model-selection'
  options?: Readonly<Record<string, string>>
  userConversationName?: string
}): string {
  return computeAgentSessionPayloadFingerprint({
    method: 'agentSession.create',
    sessionId: params.envelope.sessionId,
    fields: {
      worktree: params.worktree,
      agent: params.agent,
      resumeFrom: params.resumeFrom,
      forkFrom: params.forkFrom,
      sidePanelOf: params.sidePanelOf,
      tabId: params.tabId,
      firstMessage: params.firstMessage,
      optionsMode: params.optionsMode,
      options: params.options,
      userConversationName: params.userConversationName
    }
  })
}

export function pickStructuredAgentSessionCreateOptions(args: {
  atRest: boolean
  optionsMode?: 'replace-model-selection'
  options?: Readonly<Record<string, string>>
  resolvedOptions?: Record<string, string>
  sidePanelOf?: { parentSessionId: string }
}): Record<string, string> | undefined {
  const overlays = args.atRest
    ? args.optionsMode !== 'replace-model-selection'
    : Object.keys(args.options ?? {}).every((id) => id === AGENT_CHAT_PERMISSION_MODE_OPTION_ID)
  const pickedBase = args.options
    ? overlays
      ? { ...args.resolvedOptions, ...args.options }
      : { ...seededPermissionMode(args.resolvedOptions), ...args.options }
    : args.resolvedOptions
  return resolveSidePanelCreateOptions(args.sidePanelOf, args.options, pickedBase)
}

export function buildAtRestTabPublisher(args: {
  sessionId: string
  surfaceTabId?: string
  defaultTabId: string
  layoutOwnerIsMain: boolean
  isClosedBeforeCreate: (sessionId: string) => boolean
  capture?: (surface: { tableId: string; presentation: { raw: null; saved: [] } }) => void
  publish: () => Promise<void>
}): () => Promise<void> {
  return () => {
    const tableId = args.surfaceTabId ?? args.defaultTabId
    args.capture?.({ tableId, presentation: { raw: null, saved: [] } })
    if (args.layoutOwnerIsMain && args.isClosedBeforeCreate(args.sessionId)) {
      return Promise.resolve()
    }
    return args.publish()
  }
}
