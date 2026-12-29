import { deleteOrcaChat } from '../../native-chat/chat-deletion/orca-chat-delete'
import { createHash, randomUUID } from 'node:crypto'
import { readdir, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { BotCreate } from '#shared/rpc-contract/bots-lifecycle-params'
import { botHomeActsFor } from '#shared/bots/chats/bot-home-of'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { startBotSession, requireStructuredHost } from '../chats/bot-chat-session'
import { importMessages } from './chat-import'
import { stageFiles } from './migration-files'
import { readBundle } from './migration-bundle'
import { saveTransfer, serializedMigration, type Transfer, type Receipt } from './migration-state'

async function rollback(runtime: OrcaRuntimeService, transfer: Transfer) {
  const records = runtime.parts.bots.records
  const host = await requireStructuredHost(runtime)
  for (const sessionId of transfer.chats) {
    if (host.deps.store.getConversation(sessionId)) {
      const result = await deleteOrcaChat(runtime, sessionId)
      if (result.outcome === 'refused' && result.reason !== 'not-found') {
        throw new Error('Could not roll back the imported chat. Retry migration.')
      }
    }
  }
  if (records.list().some((b) => b.id === transfer.botId)) {
    await records.delete({ botId: transfer.botId, deleteFolder: true })
  }
}

export function receive(
  runtime: OrcaRuntimeService,
  peer: string,
  source: string,
  target: string,
  raw: string
) {
  return serializedMigration(async (state) => {
    const bundle = readBundle(raw, source, target)
    const id = bundle.transferId
    const digest = createHash('sha256').update(raw).digest('hex')
    const previous = state[id]
    const records = runtime.parts.bots.records
    records.assertEnabled()
    if (previous) {
      if (previous.peer !== peer || previous.side !== 'in' || previous.digest !== digest) {
        throw new Error('Transfer mismatch.')
      }
      if (previous.status === 'complete') {
        return previous.receipt
      }
      if (previous.status === 'aborted') {
        return null
      }
      await rollback(runtime, previous)
    }
    const chats = bundle.chats.map(() => randomUUID())
    let transfer: Transfer = {
      id,
      side: 'in',
      subject: source,
      peer,
      botId: '',
      chats,
      whole: bundle.scope === 'bot',
      paused: true,
      status: 'preparing',
      digest
    }
    await saveTransfer(transfer)
    let committed: Receipt
    try {
      const input = BotCreate.parse({
        name: bundle.bot.name,
        agent: bundle.bot.agent,
        avatar: bundle.bot.avatar,
        avatarColor: bundle.bot.avatarColor,
        ...(bundle.bot.model ? { launch: { model: bundle.bot.model } } : {})
      })
      const bot = await records.createForMigration(
        input,
        async (draft) => {
          transfer = { ...transfer, botId: draft.id }
          await saveTransfer(transfer)
        },
        async (home) => {
          const stage = await stageFiles(home, bundle.files)
          try {
            for (const name of await readdir(stage)) {
              await rename(join(stage, name), join(home, name))
            }
          } finally {
            await rm(stage, { recursive: true, force: true })
          }
        }
      )
      const context: Record<string, string> = {}
      const host = await requireStructuredHost(runtime)
      for (const [index, chat] of bundle.chats.entries()) {
        const sessionId = chats[index]
        await startBotSession(runtime, bot, {
          sessionId,
          actsFor: { actsFor: botHomeActsFor(bot, 'owner') },
          userConversationName: chat.title || undefined
        })
        await importMessages(host, sessionId, bundle, chat)
        context[sessionId] = [
          chat.summary.slice(0, 2000),
          chat.messages
            .map((m) => `${m.role}: ${m.blocks.join('\n')}`)
            .join('\n')
            .slice(-24000)
        ].join('\n')
      }
      const receipt = { botId: bot.id, name: bot.name, chats }
      await saveTransfer({ ...transfer, status: 'complete', receipt, context })
      committed = receipt
    } catch {
      await rollback(runtime, transfer)
      await saveTransfer({ ...transfer, status: 'aborted' })
      return null
    }
    runtime.parts.bots.notifyBotsChanged({ botIds: [committed.botId], kinds: ['bot', 'chats'] })
    return committed
  })
}
