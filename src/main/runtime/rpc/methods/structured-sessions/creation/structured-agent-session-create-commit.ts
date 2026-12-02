import type { StructuredSessionSurface } from '../../../../agent-session/lifecycle/structured-agent-session-close'
import { structuredAgentSessionTabId } from '../../../../../../shared/agent-session/view/structured-agent-session-projection'
import { refuse } from '../../../../../../shared/agent-session/failures/agent-session-wire-refusals'
import type {
  AgentSessionAttachResult,
  AgentSessionMutationResult
} from '../../../../../../shared/agent-session/agent-session-wire'
import type { StructuredAgentSessionCaller } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../../shared/workspace-layout/layout-owner-switch'
import { structuredAgentSessionClosedBeforeCreate } from './structured-agent-session-close-before-create'
import type { ChatTabPlacement } from '../../../../session-tabs/chat/agent-session-tab-layout'
import type { PreparedStructuredAgentSessionCreate } from './structured-agent-session-create'
import type { NewChatTabPerson } from '../../../../../bots/team-share/teammate-rules'
import { withCreateTabPerson, type ChatAuthor } from './structured-agent-session-create-tab-person'

/** The commit half. Past `attach`, a failure no longer proves the session does not exist. */
export async function commitStructuredAgentSessionCreate(args: {
  runtime: OrcaRuntimeService
  caller: StructuredAgentSessionCaller
  prepared: PreparedStructuredAgentSessionCreate
  activate: boolean
  capture?: (surface: StructuredSessionSurface) => void
  /** This machine's window made the create and opens the chat's tab where it reserved it. */
  placedByWindow?: boolean
  /** Where the creating client opens the chat, in this host's ids. */
  tabPlacement?: ChatTabPlacement
  /** Whom the chat's tab is for, named by the creator: a client's create the caller's
   *  (`callerTabPerson`), a system create whom it starts the chat for. No one: no tab anywhere. */
  person: NewChatTabPerson
  /** A person's own create (a client's, a launch): whom it acts for is stamped as it is created.
   *  A bot's chat records its own; a worker's person is its Run's. */
  stampsActsFor?: true
  /** Whom a person's own create is by when not whose list it lands in (`chatAuthorOf`). */
  author?: ChatAuthor
}): Promise<AgentSessionMutationResult<AgentSessionAttachResult>> {
  const prepared = withCreateTabPerson(args.runtime, args.prepared, args.person, args)
  const tab = prepared.tab
  const tabPlace = {
    ...(args.capture ? { capture: args.capture } : {}),
    ...(args.placedByWindow ? { placedByWindow: true } : {}),
    ...(args.tabPlacement ? { placement: args.tabPlacement } : {})
  }
  if (prepared.atRest) {
    return prepared.host.create(args.caller, prepared.attachParams, {
      ...prepared.atRest,
      ...(prepared.catalogModels ? { catalogModels: prepared.catalogModels } : {}),
      ...(prepared.hostLaunchDirectory
        ? { hostLaunchDirectory: prepared.hostLaunchDirectory }
        : {}),
      ...(tab
        ? {
            // A chat closed while it was being made gets no tab to show before main closes it.
            publishTab: () => {
              const sessionId = prepared.attachParams.envelope.sessionId
              const tableId =
                prepared.attachParams.surfaceTabId ?? structuredAgentSessionTabId(sessionId)
              args.capture?.({ tableId, presentation: { raw: null, saved: [] } })
              if (
                ORCA_LAYOUT_OWNER_IS_MAIN &&
                structuredAgentSessionClosedBeforeCreate(sessionId)
              ) {
                return Promise.resolve()
              }
              return args.runtime.publishStructuredAgentSessionTab({
                person: tab.person,
                workspaceId: tab.workspaceId,
                sessionId,
                agent: tab.agent,
                activate: args.activate,
                ...tabPlace,
                ...(prepared.attachParams.surfaceTabId
                  ? { tabId: prepared.attachParams.surfaceTabId }
                  : {})
              })
            }
          }
        : {})
    })
  }
  const result = await prepared.host.attach(args.caller, prepared.attachParams, {
    ...(prepared.hostLaunchDirectory ? { hostLaunchDirectory: prepared.hostLaunchDirectory } : {}),
    ...(prepared.catalogModels ? { catalogModels: prepared.catalogModels } : {})
  })
  if (!result.ok || !prepared.tab) {
    return result
  }
  const surfaceTabId =
    result.value.tabId ??
    prepared.attachParams.surfaceTabId ??
    structuredAgentSessionTabId(result.value.sessionId)
  args.capture?.({ tableId: surfaceTabId, presentation: { raw: null, saved: [] } })
  // A chat closed while it was being made gets no tab to show before main closes it.
  if (
    ORCA_LAYOUT_OWNER_IS_MAIN &&
    structuredAgentSessionClosedBeforeCreate(result.value.sessionId)
  ) {
    return result
  }
  try {
    await args.runtime.publishStructuredAgentSessionTab({
      person: prepared.tab.person,
      workspaceId: prepared.tab.workspaceId,
      sessionId: result.value.sessionId,
      agent: prepared.tab.agent,
      activate: args.activate,
      ...tabPlace,
      ...(surfaceTabId ? { tabId: surfaceTabId } : {})
    })
  } catch (error) {
    prepared.host.deps.logger.warn('publishing the tab of a created chat failed', {
      scope: 'create-tab-publication',
      sessionId: result.value.sessionId,
      error
    })
    return {
      ok: false,
      refusal: refuse(
        'agent_session_operation_unknown',
        { reason: 'tabUnconfirmed' },
        'The chat may have been created, but its tab could not be confirmed.'
      )
    }
  }
  // Read after publishing, which is what gives the chat its tab.
  const tabId = prepared.host.getSessionTabId?.(result.value.sessionId)
  return tabId ? { ...result, value: { ...result.value, tabId } } : result
}
