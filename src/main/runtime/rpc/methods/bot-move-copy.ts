// The bot's home and records as one file, on the computer it leaves and on the one it goes to.
import { randomUUID } from 'node:crypto'
import type { BotMoveIdentity, BotMoveLeft } from '#shared/bots/move/bot-move'
import type { ChatMoveTransferReply } from '#shared/rpc-contract/chat-move/chat-move-transfer'
import {
  changedSinceCopy,
  packBotFolder,
  unpackBotFolder,
  type PackedHome
} from '../../../bots/move/bot-move-folder'
import {
  checkMovedRecords,
  movedRecordStores,
  readMovingRecords
} from '../../../bots/move/bot-move-records'
import { BOT_TOOLS_FILE } from '../../../bots/tools/bot-tools-path'
import { botHomeFolder } from '../../../bots/workspaces/bot-home'
import { agentSessionAttachmentStoreRoot } from '../../../native-chat/agent-session-attachments/agent-session-attachment-references'
import {
  chatMovePath,
  discardChatFile,
  holdTransfer,
  removeUnusedTransfers
} from '../../../native-chat/agent-session-journal/forks/chat-move-file'
import { requireMove } from '../../../workspaces/chat-move/move-git'
import { requireMoveSpace } from '../../../workspaces/chat-move/move-space'
import type { RpcContext } from '../core'
import { assertNoComposioEvents } from './bots/composio/composio-ingress'
import type { Step } from './chat-move-transfer'
import { requireInstalledStructuredHost } from './structured-sessions/creation/structured-agent-session-gate'

/** By bot, the home this computer packed last, for every try to bring it to that computer. Lost by a restart,
 *  then the next copy is a whole one. */
const lastHomes = new Map<string, PackedHome & { move: BotMoveIdentity; sessionIds: string[] }>()
/** A new owner gets none of the old one's tools: their settings can hold keys. */
const withoutOf = ({ taker }: BotMoveIdentity) => (taker ? [BOT_TOOLS_FILE] : [])

/** By bot, the packing that began last, and its move. One whose try is over may still hang, and end after it. */
const packings = new Map<string, { moveId: string; earlier: ReadonlySet<string> }>()
const lastHomeOf = ({ botId, targetInstallationId }: BotMoveIdentity) => {
  const last = lastHomes.get(botId)
  return last?.move.targetInstallationId === targetInstallationId ? last : undefined
}

export async function packBot(
  ctx: RpcContext,
  root: string,
  { move, sessionIds, copy, since }: Extract<Step, { action: 'pack-bot' }>,
  files: Set<string>
): Promise<ChatMoveTransferReply> {
  const { records } = ctx.runtime.parts.bots
  const { botId } = move
  if (ctx.runtime.parts.bots.getConnectorCloud()?.signedInAccount() !== move.account) {
    throw new Error('bot_move_other_account')
  }
  // Before anything is waited for.
  const before = packings.get(botId)
  // A step of an earlier move that comes late.
  requireMove(!before?.earlier.has(move.moveId), 'changed')
  const earlier =
    before && before.moveId !== move.moveId
      ? new Set([...before.earlier, before.moveId])
      : (before?.earlier ?? new Set<string>())
  const packing = { moveId: move.moveId, earlier }
  packings.set(botId, packing)
  const stores = movedRecordStores(ctx.runtime)
  const bot = records.list().find((each) => each.id === botId)
  requireMove(bot, 'changed')
  await assertNoComposioEvents(stores.store.listAutomations(), botId)
  const id = randomUUID()
  files.add(id)
  const path = chatMovePath(root, { id }, 'out')
  await removeUnusedTransfers(root)
  const home = botHomeFolder(bot)
  const uploads = agentSessionAttachmentStoreRoot(root)
  const last = lastHomeOf(move)
  const work = holdTransfer(path, async () =>
    packBotFolder(
      home,
      path,
      await readMovingRecords(stores, bot, home, sessionIds, uploads),
      last?.copy === since ? last : undefined,
      withoutOf(move)
    )
  )
  const { leftOut, packed, ...file } = await work.catch(async (error: unknown) => {
    await discardChatFile(root, { id })
    throw error
  })
  requireMove(packings.get(botId) === packing, 'changed')
  lastHomes.set(botId, { ...packed, move, copy, sessionIds })
  return { file: { id, ...file }, leftOut }
}

/** What changed since this move's last copy. Null when this computer no longer knows that copy. */
export async function changedInMovingBot(
  ctx: Pick<RpcContext, 'runtime'>,
  move: BotMoveIdentity
): Promise<BotMoveLeft | null> {
  const bot = ctx.runtime.parts.bots.records.list().find(({ id }) => id === move.botId)
  // An earlier try's copy may hold what never got to the other computer.
  const base = lastHomes.get(move.botId)
  if (!bot || base?.move.moveId !== move.moveId) {
    return null
  }
  const { deps } = await requireInstalledStructuredHost(ctx)
  const home = botHomeFolder(bot)
  const uploads = agentSessionAttachmentStoreRoot(deps.journalDatabase.stateDirectory)
  const stores = movedRecordStores(ctx.runtime)
  const records = await readMovingRecords(stores, bot, home, base.sessionIds, uploads)
  return changedSinceCopy(home, records, base, withoutOf(move))
}

export async function unpackBot(
  ctx: RpcContext,
  root: string,
  { file, move, copy }: Extract<Step, { action: 'unpack-bot' }>
): Promise<ChatMoveTransferReply> {
  const path = chatMovePath(root, file, 'in')
  const { records: bots } = ctx.runtime.parts.bots
  const leftOut = await holdTransfer(path, () =>
    bots.arrivals.keepHome(move, copy, async (to, records, earlier) => {
      const left = await unpackBotFolder(path, file, to, records, earlier, requireMoveSpace)
      await checkMovedRecords(movedRecordStores(ctx.runtime), move.botId, records)
      return left
    })
  )
  return { leftOut }
}
