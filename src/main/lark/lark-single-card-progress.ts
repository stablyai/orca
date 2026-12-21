// 仅从本机原话题交接记录读取接手方事项，群消息和旧评估不能改变执行状态。
import { botChangeConcerns } from '../../shared/bots/bot-change-scope'
import { botItemEventAssignee } from '../../shared/bots/bot-item-schema'
import type { BotItemsRemote } from '../bots/bot-items-ops'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

type FollowCard = {
  controller: AbortController
  update: (progress: string, done: boolean) => Promise<void>
}
export type ReadSingleCardProgress = (
  externalId: string,
  rootKey: string,
  follow?: FollowCard
) => Promise<string[]>

// 交接后允许同一事项转派，仅信任本地事件中从原负责人连续转出的记录。
async function readAssignedItem(store: BotItemsRemote, uid: string, owner: string) {
  const item = await store.get(uid)
  if (!item || item.ownerBotId === owner) {
    return item
  }
  const events = await store.events(uid, 0, -1)
  let current = owner
  for (const event of events) {
    if (event.kind !== 'reassigned') {
      continue
    }
    const from = botItemEventAssignee(event.data.from)
    const to = botItemEventAssignee(event.data.to)
    if (
      (from?.kind === 'bot' && from.botId === current) ||
      (from?.kind === 'owner' && current === '')
    ) {
      current = to?.kind === 'bot' ? to.botId : ''
    }
  }
  return current === item.ownerBotId ? item : null
}

export async function readSingleCardProgress(
  runtime: OrcaRuntimeService,
  externalId: string,
  rootKey: string,
  follow?: FollowCard
): Promise<string[]> {
  // 1. 限定原群、话题及发起交接的轮次。
  const rows = runtime
    .getOrchestrationDb()
    .db.prepare(`
    SELECT DISTINCT to_bot_id, json_extract(record,'$.item') AS uid
    FROM bot_requests WHERE from_bot_id = ? AND purpose = 'handoff' AND to_bot_id <> from_bot_id
      AND json_extract(record,'$.conversation.source') = 'lark'
      AND json_extract(record,'$.conversation.externalId') = ?
      AND json_extract(record,'$.originPlace.source') = 'lark'
      AND json_extract(record,'$.originPlace.placeId') = ?
      AND root_key = ?
    `)
    .all(
      process.env.ORCA_LARK_SINGLE_CARD_BOT_ID!,
      externalId,
      process.env.ORCA_LARK_SINGLE_CARD_CHAT_ID!,
      rootKey
    )
  if (!rows.length) {
    follow?.controller.abort('settled')
    return []
  }
  // 2. 以当前事项版本为准，交接回执不能证明任务完成。
  const store = await runtime.botItems.existingStore(false)
  const labels = {
    planned: 'Handed off',
    working: 'In progress',
    waiting: 'Waiting',
    needs_you: 'Needs input',
    done: 'Completed',
    canceled: 'Canceled'
  }
  const states: string[] = []
  const completed = new Set<string>()
  let unresolved = false
  const active = new Map<
    string,
    { original: string; owner: string; version: number; index: number }
  >()
  for (const row of rows) {
    const item =
      store && typeof row.uid === 'string' && typeof row.to_bot_id === 'string'
        ? await readAssignedItem(store, row.uid, row.to_bot_id)
        : null
    if (item && typeof row.to_bot_id === 'string') {
      if (item.status === 'done') {
        completed.add(item.uid)
      } else if (item.status !== 'canceled') {
        active.set(item.uid, {
          original: row.to_bot_id,
          owner: item.ownerBotId,
          version: item.version,
          index: states.length
        })
      }
      states.push(`Item ${item.number} · ${labels[item.status]}`)
    } else {
      unresolved = true
      states.push('Handed off, status unknown')
    }
  }
  if (!follow || follow.controller.signal.aborted) {
    return states
  }
  // 3. 只订阅已关联的本机事项，串行刷新同一卡，终态或连接关闭即解除。
  const { controller, update } = follow
  let last = ''
  let queue = Promise.resolve()
  const refresh = async () => {
    for (const [uid, track] of active) {
      const item = await readAssignedItem(store!, uid, track.original)
      if (!item) {
        unresolved = true
        states[track.index] = 'Owner changed, status unknown'
        active.delete(uid)
      } else if (item.version > track.version) {
        track.owner = item.ownerBotId
        track.version = item.version
        states[track.index] = `Item ${item.number} · ${labels[item.status]}`
        if (item.status === 'done') {
          completed.add(uid)
        }
        if (item.status === 'done' || item.status === 'canceled') {
          active.delete(uid)
        }
      }
    }
    const status = states.join(', ')
    if (!controller.signal.aborted && status !== last) {
      await update(status, completed.size === states.length)
      last = status
    }
    if (!active.size) {
      controller.abort(unresolved ? 'unresolved' : 'settled')
    }
  }
  const stop = runtime.onClientEvent((event) => {
    if (
      event.type !== 'botsChanged' ||
      ![...active].some(
        ([uid, { owner }]) =>
          botChangeConcerns(event, { botId: owner, kinds: ['items'] }) &&
          (event.itemUids?.[owner]?.includes(uid) ?? true)
      )
    ) {
      return
    }
    queue = queue.then(refresh).catch(() => {
      controller.abort()
      console.warn('[lark] single-card progress update failed')
    })
  })
  controller.signal.addEventListener('abort', stop, { once: true })
  queue = queue.then(refresh)
  await queue
  return states
}
