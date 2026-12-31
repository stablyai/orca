import { isSettableBotAvatar } from '#shared/bot-avatar'
import { randomUUID } from 'node:crypto'
import { MigrationReceipt, type MigrationRequest } from '#shared/rpc-contract/bot-migration'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { botNamed } from '../../runtime/rpc/methods/bots/access/caller-bot'
import { readBotChatsNow } from '../../runtime/rpc/methods/bots/chats/chat-list'
import { botChatForOpen } from '../../runtime/rpc/methods/bots/chats/chat-reach'
import { botOfSession } from '../chats/bot-session-tabs'
import { requireStructuredHost } from '../hosts/bot-structured-host'
import { closeBotChatOnRequest } from '../chats/bot-chat-close-request'
import { chatPersonOf } from '../team-share/chat-tab-person'
import { botHomeFolder } from '../workspaces/bot-home'
import { exportChat } from './chat-export'
import { migrationFiles } from './migration-files'
import { readBundle } from './migration-bundle'
import { serializedMigration, saveTransfer, writingChat, type Transfer } from './migration-state'

async function migrationPeer(
  hosts: OrcaRuntimeService['parts']['orchestration'],
  destination: string,
  source: string
) {
  const server = await hosts.resolveOrchestrationWorkerServer(destination)
  if (server.sharedHost) {
    throw new Error('Choose a paired desktop server.')
  }
  const options = { expectedEnvironmentPairingRevision: server.pairingRevision }
  const { target, attachmentVersion } = await hosts.callOrchestrationWorkerServer(
    server.environmentId,
    'bots.migration.peer',
    { source },
    10000,
    undefined,
    options
  )
  if (target === source) {
    throw new Error('Cannot move to the same host.')
  }
  return { server, options, target, attachmentVersion }
}

export async function migrate(
  runtime: OrcaRuntimeService,
  request: MigrationRequest,
  source: string
) {
  const {
    orchestration: hosts,
    bots: { records }
  } = runtime.parts
  records.assertEnabled()
  const host = await requireStructuredHost(runtime)
  const chat = request.chat?.replace(/^(?:chat:)?(?:orca_session_id:)?/, '')
  const bot = request.bot
    ? botNamed(runtime, request.bot)
    : chat && botOfSession(records, chat, host)
  if (!bot || bot.shareViewer) {
    throw new Error('Choose a bot you own.')
  }
  const { server, options, target, attachmentVersion } = await migrationPeer(
    hosts,
    request.to,
    source
  )
  const whole = Boolean(request.bot)
  const subject = JSON.stringify([bot.id, whole, chat ?? null, !!request.includeChats])
  const peer = JSON.stringify([server.peerFingerprint, target])
  return serializedMigration(async (state) => {
    const existing = Object.values(state).filter(
      (t) => t.side === 'out' && t.status !== 'aborted' && t.botId === bot.id
    )
    const previous = existing.find((t) => t.subject === subject && t.peer === peer)
    const archive = async (ids: string[]) => {
      if (request.archiveLocal) {
        for (const id of ids) {
          await closeBotChatOnRequest(runtime, bot, id)
        }
      }
    }
    if (previous?.receipt) {
      await archive(previous.chats)
      return previous.receipt
    }
    if (
      existing.some((t) => t !== previous && (whole || t.whole || t.chats.includes(chat ?? '')))
    ) {
      throw new Error('Already moving or moved. Retry with the original selection and destination.')
    }
    const rows = readBotChatsNow(runtime, bot, null, true).filter(
      (row) => request.includeChats || row.id === chat
    )
    if (chat && rows.length !== 1 && !previous) {
      throw new Error('Chat does not belong to this bot.')
    }
    const selected = []
    if (!previous?.raw) {
      for (const row of rows) {
        const current = await botChatForOpen(runtime, bot, row.id)
        if (
          !current ||
          chatPersonOf(runtime, records.list(), current.sessionId).starter !== 'owner'
        ) {
          throw new Error('Cannot verify chat ownership.')
        }
        selected.push({ ...row, id: current.sessionId })
      }
    }
    const schedules = runtime.parts.commands.automations
    const forBot = () => schedules.list().filter((entry) => entry.bot?.botId === bot.id)
    let transfer: Transfer = previous ?? {
      id: randomUUID(),
      side: 'out',
      subject,
      peer,
      botId: bot.id,
      chats: selected.map((row) => row.id),
      whole,
      paused: bot.paused,
      automations: whole
        ? forBot()
            .filter((entry) => entry.enabled)
            .map((entry) => entry.id)
        : [],
      status: 'preparing'
    }
    const setSchedules = async (enabled: boolean) => {
      for (const entry of forBot()) {
        if (transfer.automations?.includes(entry.id) && entry.enabled !== enabled) {
          await schedules.update(
            entry.id,
            { enabled },
            { unchangedSince: { bot: entry.bot, on: entry.on } }
          )
        }
      }
    }
    const cancel = async () => {
      if (whole) {
        await setSchedules(true)
      }
      if (whole && !transfer.paused) {
        await records.update(bot.id, { paused: false })
      }
      await saveTransfer({ ...transfer, raw: undefined, status: 'aborted' })
    }
    if (!transfer.raw) {
      transfer = { ...transfer, chats: selected.map((r) => r.id) }
      await saveTransfer(transfer)
      try {
        if (whole && !bot.paused) {
          await records.update(bot.id, { paused: true })
        }
        if (whole) {
          await setSchedules(false)
        }
        const chats = []
        for (const row of selected) {
          const record = host.deps.store.getConversation(row.id)
          if (
            writingChat(row.id) ||
            record?.ownerObservation.claimStatus !== 'released' ||
            record.ownerObservation.handoffStage
          ) {
            throw new Error('Stop active sessions before moving.')
          }
          chats.push(await exportChat(host, row))
        }
        if (
          attachmentVersion !== 1 &&
          chats.some((entry) => entry.messages.some((message) => message.attachments?.length))
        ) {
          throw new Error('Update the destination to move attachments.')
        }
        const files = await migrationFiles(botHomeFolder(bot))
        const raw = JSON.stringify({
          version: 1,
          transferId: transfer.id,
          source,
          target,
          scope: whole ? 'bot' : 'chat',
          bot: {
            id: bot.id,
            name: bot.name,
            purpose: files.find((file) => file.path === 'SOUL.md')?.text.split('\n\n')[0] ?? '',
            avatar: isSettableBotAvatar(bot.avatar) ? bot.avatar : undefined,
            avatarColor: bot.avatarColor ?? undefined,
            agent: bot.agent,
            model: bot.launch?.model
          },
          files,
          chats
        })
        readBundle(raw, source, target)
        if (whole && forBot().some((entry) => entry.enabled)) {
          throw new Error('The bot’s schedules changed during migration.')
        }
        if (JSON.stringify(files) !== JSON.stringify(await migrationFiles(botHomeFolder(bot)))) {
          throw new Error('The bot’s files changed during migration.')
        }
        transfer = { ...transfer, status: 'sending', raw }
        await saveTransfer(transfer)
      } catch (error) {
        await cancel()
        throw error
      }
    }
    const reply = await hosts
      .callOrchestrationWorkerServer(
        server.environmentId,
        'bots.migration.import',
        { source, raw: transfer.raw! },
        120000,
        undefined,
        options
      )
      .catch(() => {
        throw new Error(
          'The destination did not confirm the move. Retry with the same source, selection and server. The selected chats remain read-only until confirmed.'
        )
      })
    if (reply === null) {
      await cancel()
      throw new Error('Migration cancelled. Source retained.')
    }
    const receipt = MigrationReceipt.parse(reply)
    if (receipt.chats.length !== transfer.chats.length) {
      throw new Error('Unconfirmed migration. Retry with the same destination.')
    }
    await saveTransfer({ ...transfer, status: 'complete', raw: undefined, receipt })
    await archive(transfer.chats)
    return receipt
  })
}
