import { openCodexThreadFitted } from './codex-bot-tools-fit'
import type { CodexHomeState } from './codex-bot-launch-options'
import type { CodexSession } from '../session-lifecycle/codex-structured-session-state'
import type { StructuredAgentSessionAdapter } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { isCodexAppServerRequestError } from '../../app-server/codex-app-server-request-error'
import type { CodexHomeContext } from '../../../../shared/bots/bot-codex-home-context'
import { readRecord } from '../../app-server/codex-item-field-readers'
import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'
import { listCodexModelPages } from '../catalog/codex-structured-model-catalog'
import type { CodexStructuredLaunch } from '../session-lifecycle/codex-structured-session-state'

export function contextForModel(context: CodexHomeContext | undefined, model?: string) {
  return context?.model === model ? context : undefined
}

export function sameHomeContext(a?: CodexHomeContext, b?: CodexHomeContext): boolean {
  return a?.model === b?.model && a?.window === b?.window && a?.compact === b?.compact
}

export async function withCodexHomeContext(
  connection: Pick<CodexAppServerConnection, 'request' | 'relay'>,
  launch: CodexStructuredLaunch
): Promise<CodexStructuredLaunch> {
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
    return launch
  }
}

export function staleHomeTurn(host: CodexHomeState, model?: string): boolean {
  return (
    host.homeContextStale === true ||
    (host.homeContextModel !== undefined &&
      (host.homeContextModel !== model ||
        !sameHomeContext(host.homeContext, host.readHomeContext?.())))
  )
}

export function homeModelRestart(
  sessions: ReadonlyMap<string, CodexSession>
): NonNullable<StructuredAgentSessionAdapter['requiresModelTransitionRestart']> {
  return ({ sessionId, fence, executionOptions }) => {
    const session = sessions.get(sessionId)
    if (!session || session.fence !== fence || !session.readHomeContext) {
      return false
    }
    const model =
      executionOptions?.model ?? session.options.get('model') ?? session.reportedOptions.model
    return !sameHomeContext(session.homeContext, contextForModel(session.readHomeContext(), model))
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
  if (launch.readHomeContext) {
    state.readHomeContext = launch.readHomeContext
    state.homeContext = contextForModel(launch.homeContext, launch.model)
    const relay = connection.relay
    if (relay?.reattached || relay?.rebuilt) {
      state.homeContextStale = relay.homeContextChanged ?? !!state.homeContext
      if (!state.homeContextStale && state.homeContext) {
        state.homeContextModel = state.homeContext.model
      }
    }
  }
  const limited = await withCodexHomeContext(connection, launch)
  current()
  const resumeEvidence = { archived: false }
  const open = (settings: CodexStructuredLaunch) =>
    openCodexThreadFitted(connection, { ...settings, resumeEvidence }, options, log)
  try {
    const opened = await open(limited)
    if (limited !== launch) {
      state.homeContextModel = launch.model
    }
    return { opened, state }
  } catch (error) {
    if (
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
