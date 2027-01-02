import type { StructuredAgentSessionProviderOpenResult } from '../../native-chat/agent-session-wire/startup/structured-agent-session-provider-open-contract'
import {
  isAcpReadySession,
  type AcpStructuredChild
} from '../session/children/acp-structured-child'
import { listsEveryAcpModel } from './acp-model-menu'
import type { AcpStructuredSession } from '../session/acp-structured-session-contract'
import type { AcpStructuredSessionAdapterDeps } from '../session/acp-structured-session-adapter-deps'
import { reportAcpOptions } from '../timeline/acp-session-event-routing'

/** Keeps a session's own short menu out of the catalog, and adds the rest once the agent lists it. */
export function completeAcpModelListing(
  session: AcpStructuredChild,
  opened: StructuredAgentSessionProviderOpenResult,
  deps: Pick<AcpStructuredSessionAdapterDeps, 'onEvent' | 'logger'>
): StructuredAgentSessionProviderOpenResult {
  if (!session.spec.dialect.listModels || !isAcpReadySession(session)) {
    return opened
  }
  void loadAcpModelListing(session, deps)
  const { catalogListing, ...rest } = opened
  return listsEveryAcpModel(session.options) ? { ...rest, catalogListing } : rest
}

async function loadAcpModelListing(
  session: AcpStructuredSession,
  { onEvent, logger }: Pick<AcpStructuredSessionAdapterDeps, 'onEvent' | 'logger'>
): Promise<void> {
  const { options, connection } = session
  try {
    const models = await options.dialect.listModels?.(
      (method, params) => connection.requestExtension(method, params),
      session.lane.translator.providerSessionId
    )
    if (models?.length && !session.ended && session.journalClosed === null) {
      options.fullModelList = models
      const listing = options.modelListing.start(Boolean(connection.kept))
      reportAcpOptions(session, onEvent, undefined, { listing })
    }
  } catch (error) {
    if (!session.ended && !connection.closed) {
      logger?.warn('ACP model listing failed', {
        scope: 'acp-model-listing',
        sessionId: session.sessionId,
        error
      })
    }
  }
}
