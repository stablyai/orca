import type { BotController } from './bot-controller'
import type { Bot } from '../../shared/bot-types'
import type { AgentSessionRecordStore } from '../runtime/agent-session/records/agent-session-record-store'
import { structuredTargetSelectionsEqual } from '../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import type { StructuredAgentSessionTargetSelection } from '../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { runKeyedSerializedOperation } from '../../shared/concurrency/keyed-serialized-operations'

const lanes = new WeakMap<object, Map<string, Promise<void>>>()

// Seat creation must see either the old roster before a batch previews it or the committed default.
// Acquire sorted bot lanes before any room queue. The controller can wait for a room during deletion.
export function withBotDefaults<T>(
  owner: object,
  botIds: readonly string[],
  work: () => Promise<T>
): Promise<T> {
  const queue = lanes.get(owner) ?? new Map<string, Promise<void>>()
  lanes.set(owner, queue)
  const ids = [...new Set(botIds)].sort()
  const next = (index: number): Promise<T> =>
    index === ids.length
      ? work()
      : runKeyedSerializedOperation(queue, ids[index], () => next(index + 1))
  return next(0)
}

// A whole-bot switch commits defaults separately. Its deferred Home handoff, like a
// chat-only switch, must never publish a retained model over a newer bot setup.
export function botChatPick(
  scope: 'home' | 'side' | 'group',
  target: StructuredAgentSessionTargetSelection
): StructuredAgentSessionTargetSelection {
  return scope === 'home' ? { ...target, botChatOnly: true } : target
}

type Picked = StructuredAgentSessionTargetSelection
export function planBotChatPick(
  row: { scope: 'home' | 'group' | 'side'; active: string; current: { agent: string } },
  before: Picked | null,
  { agent, model, effort }: { agent: string; model?: string; effort?: string }
) {
  if (row.current.agent === agent) {
    return before ? botChatPick(row.scope, before) : null
  }
  if (row.active === agent) {
    return null
  }
  const options = { ...(model ? { model } : {}), ...(effort ? { effort } : {}) }
  return botChatPick(row.scope, { agent, ...(model || effort ? { options } : {}) })
}

// Only change writeback authority. Restaging via the provider would refilter saved options.
export async function retainHomePick(
  store: Pick<AgentSessionRecordStore, 'getRecord' | 'updateRecord'>,
  session: string,
  before: Picked,
  stillCurrent: () => boolean
) {
  const record = store.getRecord(session)
  if (!record || !structuredTargetSelectionsEqual(record.stagedTargetSelection, before)) {
    return false
  }
  const targetSelection = botChatPick('home', before)
  await store.updateRecord(
    session,
    { kind: 'staged-target-selection', targetSelection, now: Date.now() },
    () => {
      if (store.getRecord(session) !== record || !stillCurrent()) {
        throw new Error('Home changed during provider switch')
      }
    }
  )
  return structuredTargetSelectionsEqual(
    store.getRecord(session)?.stagedTargetSelection,
    targetSelection
  )
}

export function botSwitchLaunch(
  bot: Bot,
  {
    agent,
    model,
    effort,
    resetEffort
  }: { agent: string; model?: string; effort?: string; resetEffort?: boolean },
  choice: { model?: string; effort?: string }
) {
  const sameAgent = agent === bot.agent
  const nextModel = model ?? (sameAgent ? bot.launch?.model : choice.model)
  const nextEffort = effort ?? (sameAgent ? bot.launch?.options?.effort : choice.effort)
  const options = {
    ...(sameAgent ? bot.launch?.options : {}),
    ...(nextEffort ? { effort: nextEffort } : {})
  }
  if (resetEffort) {
    delete options.effort
  }
  const launch =
    nextModel || Object.keys(options).length
      ? { model: nextModel, ...(Object.keys(options).length ? { options } : {}) }
      : null
  return launch
}

export function saveBotDefault(
  bots: Pick<BotController, 'setHome'>,
  bot: Bot,
  homeId: string,
  owner: string,
  agent: Bot['agent'],
  launch: ReturnType<typeof botSwitchLaunch>,
  switchSignal?: AbortSignal
) {
  return bots.setHome(
    bot.id,
    'owner',
    {
      sessionId: homeId,
      agent,
      onlyIfSameHomeRoot: (id) => id,
      switchCommit: owner,
      switchSignal,
      expectedSetup: { agent: bot.agent, launch: bot.launch }
    },
    { agent, launch }
  )
}

export function chatSelection(
  active: string,
  { agent, model, effort }: { agent: string; model?: string; effort?: string },
  prior?: Picked
) {
  const retained = prior?.agent === agent ? prior : undefined
  const options = {
    ...retained?.options,
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {})
  }
  const targetSelection =
    agent === active
      ? null
      : {
          agent,
          ...(retained?.permissionMode && { permissionMode: retained.permissionMode }),
          ...(Object.keys(options).length ? { options } : {})
        }
  return { options, targetSelection }
}
