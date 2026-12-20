// Local desktop chat-action adapter contract, registry, and shared waking-thread/source guards.
import type { Bot } from '../../shared/bot-types'
import type { BotConnectorWorkspace } from '../../shared/bots/bot-connectors-view'
import type {
  ConnectorActionArgs,
  ConnectorActionResponse,
  ConnectorActionVerb
} from '../../shared/connector-action-contract'
import type { ConnectorTurnFor } from '../../shared/connectors/connector-cloud-contract'
import { wrongSourceRefusal, type CoreChatVerb } from '../../shared/connectors/chat-app-registry'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import type { ReplyTarget } from '../external-conversations/external-conversation-types'
import type { LocalConnectorSource } from './capabilities'
import type { PostToOwnerRuntime } from './post-to-owner'

export type LocalActionVerbCapability = {
  readonly status: 'yes' | 'partial' | 'no'
  readonly reason?: string
}

export type LocalChatCapabilitiesView = {
  readonly source: LocalConnectorSource
  readonly command: string | null
  readonly label: string
  readonly sender?: string
  readonly verbs: Partial<Record<CoreChatVerb, LocalActionVerbCapability>>
  readonly restrictions?: readonly string[]
  readonly available: boolean
  readonly unavailableReason?: string
}

export type LocalChatActionRuntime = Partial<PostToOwnerRuntime> & {
  getExternalConversationSeam?: () => Pick<ExternalConversationSeam, 'replyTarget'> | null
}

export type LocalActionContext = {
  readonly bot: Bot
  readonly sessionId: string
  readonly runtime: LocalChatActionRuntime
  readonly wakingTarget: ReplyTarget | null
  readonly actsFor: ConnectorTurnFor | undefined
  readonly signal: AbortSignal
}

export type LocalChatActions = {
  readonly source: LocalConnectorSource
  /** True when `orca bot reply --react` can dispatch through this adapter's `react` verb. */
  readonly supportsWakingReact?: boolean
  /** Workspaces/accounts connected for this bot without calling Orca Cloud. */
  places(bot: Bot, runtime: LocalChatActionRuntime): Promise<BotConnectorWorkspace[]>
  /** Live capability summary intersecting implemented handlers and this bot's live grants. */
  capabilities(bot: Bot, runtime: LocalChatActionRuntime): Promise<LocalChatCapabilitiesView | null>
  /** True when `ref` addresses the same chat/thread as `wakingTarget` (refused with `use_reply`). */
  matchesWakingTarget(ref: string, wakingTarget: ReplyTarget): boolean
  /** Execute a scoped action verb on this local connector. */
  act(
    input: { verb: ConnectorActionVerb; ref?: string; args: ConnectorActionArgs },
    context: LocalActionContext
  ): Promise<ConnectorActionResponse>
}

export const USE_REPLY_REFUSAL =
  "This is the conversation that woke you. Nothing sent. Use `orca bot reply --text '...'` or your final answer."

const localAdapters = new Map<LocalConnectorSource, LocalChatActions>()

export function registerLocalChatActions(adapter: LocalChatActions): () => void {
  localAdapters.set(adapter.source, adapter)
  return () => {
    if (localAdapters.get(adapter.source) === adapter) {
      localAdapters.delete(adapter.source)
    }
  }
}

export function getLocalChatActions(source: LocalConnectorSource): LocalChatActions | null {
  return localAdapters.get(source) ?? null
}

export function listLocalChatActions(): LocalChatActions[] {
  return [...localAdapters.values()]
}

/** Dispatches one scoped verb to a local desktop adapter, enforcing source and waking-place invariants. */
export async function runLocalChatAction(
  adapter: LocalChatActions,
  input: { verb: ConnectorActionVerb; ref?: string; args: ConnectorActionArgs },
  context: LocalActionContext
): Promise<ConnectorActionResponse> {
  const refRefusal =
    wrongSourceRefusal(adapter.source, input.ref) ??
    wrongSourceRefusal(adapter.source, input.args.workspace, { explicitOnly: true })
  if (refRefusal !== null) {
    return { ok: false, refusal: refRefusal.code, message: refRefusal.message }
  }
  if (
    (input.verb === 'post' || input.verb === 'attach') &&
    input.ref !== undefined &&
    context.wakingTarget &&
    context.wakingTarget.key.source === adapter.source &&
    adapter.matchesWakingTarget(input.ref, context.wakingTarget)
  ) {
    return { ok: false, refusal: 'use_reply', message: USE_REPLY_REFUSAL }
  }
  return adapter.act(input, context)
}
