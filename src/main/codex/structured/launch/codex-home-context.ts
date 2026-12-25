import { codexHomeStamp } from '../../app-server/codex-home-stamp'
import { openCodexThreadFitted } from './codex-bot-tools-fit'
import type { CodexHomeState } from './codex-bot-launch-options'
import type {
  CodexSession,
  CodexStructuredLaunch
} from '../session-lifecycle/codex-structured-session-state'
import type { StructuredAgentSessionAdapter } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { isCodexAppServerRequestError } from '../../app-server/codex-app-server-request-error'
import type { CodexHomeContext } from '../../../../shared/bots/bot-codex-home-context'
import { readRecord } from '../../app-server/codex-item-field-readers'
import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'
import { listCodexModelPages } from '../catalog/codex-structured-model-catalog'

export function contextForModel(context: CodexHomeContext | undefined, model?: string) {
  return context?.model === model ? context : undefined
}

export function sameHomeContext(a?: CodexHomeContext, b?: CodexHomeContext): boolean {
  return a?.model === b?.model && a?.window === b?.window && a?.compact === b?.compact
}

async function withCodexHomeContext(
  connection: Pick<CodexAppServerConnection, 'request' | 'relay'>,
  launch: CodexStructuredLaunch
): Promise<CodexStructuredLaunch | null> {
  const limits = contextForModel(launch.homeContext, launch.model)
  if (!limits || launch.readOnly || connection.relay?.reattached || connection.relay?.rebuilt) {
    return launch
  }
  const deadline = Date.now() + 3000
  const request = (method: string, params: Record<string, unknown>) =>
    connection.request(method, params, { timeoutMs: Math.max(1, deadline - Date.now()) })
  try {
    const features = readRecord(await request('experimentalFeature/list', { limit: 500 })).data
    if (
      !Array.isArray(features) ||
      !features.some(
        (row) =>
          readRecord(row).name === 'subagent_default_context_limits' &&
          ['underDevelopment', 'beta', 'stable'].includes(String(readRecord(row).stage))
      )
    ) {
      return launch
    }
    const catalog = await listCodexModelPages((params) => request('model/list', params))
    if (!catalog.models.some((model) => model.id === limits.model)) {
      return launch
    }
    return {
      ...launch,
      threadConfig: {
        ...launch.threadConfig,
        'features.subagent_default_context_limits': true,
        suppress_unstable_features_warning: true,
        model_context_window: limits.window,
        ...(limits.compact === undefined ? {} : { model_auto_compact_token_limit: limits.compact }),
        ...(limits.compact && launch.threadConfig?.['features.async_compaction']
          ? { 'features.async_compaction': true }
          : {})
      }
    }
  } catch {
    return null
  }
}

export function staleHomeTurn(host: CodexHomeState, model?: string): boolean {
  return (
    host.homeContextStale === true ||
    (host.homeContextModel !== undefined && host.homeContextModel !== model) ||
    !sameHomeContext(host.requestedHomeContext, contextForModel(host.readHomeContext?.(), model))
  )
}

type HomeSession = CodexHomeState &
  Pick<CodexSession, 'fence' | 'options' | 'reportedOptions'> & {
    connection: Pick<CodexAppServerConnection, 'relay'>
  }

export function homeModelRestart(
  sessions: ReadonlyMap<string, HomeSession>
): NonNullable<StructuredAgentSessionAdapter['requiresModelTransitionRestart']> {
  return ({ sessionId, fence, executionOptions }) => {
    const session = sessions.get(sessionId)
    if (!session || session.fence !== fence || !session.readHomeContext) {
      return false
    }
    const model =
      executionOptions?.model ?? session.options.get('model') ?? session.reportedOptions.model
    const changed = session.codexHomeAttempt?.outcome === 'retry' || staleHomeTurn(session, model)
    if (session.connection.relay?.settleReplayForOutgrown) {
      // Route retained transitions through the asynchronous replay and idle checks.
      session.homeTransitionModel = changed ? model : undefined
      return false
    }
    return changed
  }
}

type OpenArgs = Parameters<typeof openCodexThreadFitted>
export async function openHomeAwareThread(
  connection: Pick<CodexAppServerConnection, 'request' | 'relay'>,
  launch: CodexStructuredLaunch,
  options: OpenArgs[2],
  log: OpenArgs[3],
  current: () => void
) {
  const state: CodexHomeState = {}
  const relay = connection.relay
  const kept = relay?.reattached || relay?.rebuilt
  const requested = contextForModel(launch.homeContext, launch.model)
  const limited = await withCodexHomeContext(connection, launch)
  current()
  if (launch.readHomeContext && !launch.readOnly) {
    state.homeLaunchModel = launch.model
    state.readHomeContext = launch.readHomeContext
    state.requestedHomeContext = requested
    if (kept) {
      state.homeContextStale = relay.homeContextChanged ?? !!requested
    }
    if (requested) {
      const stamp = codexHomeStamp(requested)
      const previous = launch.previousHomeContext
      const matching = previous?.stamp === stamp ? previous : undefined
      if (kept) {
        // The relay's launch note records intent before Codex has seen the configuration.
        if (!state.homeContextStale && relay.relayId && matching?.relayId === relay.relayId) {
          state.codexHomeAttempt = matching
          if (matching.outcome === 'accepted') {
            state.homeContextModel = requested.model
          }
        } else {
          state.homeContextStale = true
        }
      } else {
        state.codexHomeAttempt = {
          stamp,
          relayId: relay?.relayId,
          outcome: limited === null && matching?.outcome !== 'retry' ? 'retry' : 'default'
        }
      }
    }
  }
  const resumeEvidence = { archived: false }
  const open = (settings: CodexStructuredLaunch) =>
    openCodexThreadFitted(connection, { ...settings, resumeEvidence }, options, log)
  try {
    const opened = await open(limited ?? launch)
    if (limited && limited !== launch && state.codexHomeAttempt) {
      state.codexHomeAttempt.outcome = 'accepted'
      state.homeContextModel = launch.model
    }
    return { opened, state }
  } catch (error) {
    if (
      !limited ||
      limited === launch ||
      !isCodexAppServerRequestError(error) ||
      !['thread/start', 'thread/resume'].includes(error.method) ||
      !/model_context_window|model_auto_compact_token_limit|subagent_default_context_limits/i.test(
        error.message
      )
    ) {
      throw error
    }
    current()
    return { opened: await open(launch), state }
  }
}
