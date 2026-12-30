import { vi } from 'vitest'
import { botChat, receiveBotHomeMail } from './sending-bot-turn.test-fixture'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { join } from 'node:path'
import { applyJournalWriterEffect } from '../../../../../native-chat/agent-session-journal/journal-writer-effects'
import { ensureAgentSessionAttachmentClaimTables } from '../../../../../native-chat/agent-session-attachments/agent-session-attachment-claims'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { BotGroupRuntime } from '../../../../../bots/groups/bot-group-runtime'
import { deliverRemoteAsks } from '../../../../../bots/groups/bot-group-remote'
import { remoteAsksFor } from '../../../../../bots/groups/bot-group-remote-question'
import { botGroupRemoteKey, type BotGroup } from '#shared/bots/groups/bot-group'
import { AgentSessionAttachmentStore } from '../../../../../native-chat/agent-session-attachments/agent-session-attachment-store'
import {
  setAgentSessionAttachmentStore,
  setAgentSessionAttachmentWriter
} from '../../../../../native-chat/agent-session-attachments/agent-session-attachment-store-registry'
import type { OrchestrationEnvironmentTransport } from '../../../../orchestration/federation/environment-transport'

// Two generated 2×1 PNGs for the paired attachment and mail RPCs.
export async function pairedGroupImages(
  dir: string,
  a: { runtime: OrcaRuntimeService },
  b: { runtime: OrcaRuntimeService; db: OrchestrationDb },
  transport: OrchestrationEnvironmentTransport,
  chat: string,
  second: boolean
) {
  const bot = botChat('Docs', chat)
  const otherChat = '33333333-3333-4333-8333-333333333333'
  const other = botChat('Review', otherChat)
  const otherBot = { ...other.bot, id: 'bot-2', folderWorkspaceId: 'w2' }
  receiveBotHomeMail(b.runtime, bot, {
    others: second
      ? [
          {
            ...other.record,
            location: { ...other.record.location, workspaceId: folderWorkspaceKey('w2') }
          }
        ]
      : []
  })
  if (second) {
    vi.spyOn(b.runtime.parts.bots.records, 'list').mockReturnValue([bot.bot, otherBot])
  }
  const groups = new BotGroupRuntime(a.runtime)
  vi.spyOn(a.runtime.parts.mail, 'ensureOrchestrationPeerMailRelay').mockImplementation(() => {})
  const host = new AgentSessionAttachmentStore(join(dir, 'a', 'agent-session-attachments'), {
    hasSession: () => true
  })
  const peer = new AgentSessionAttachmentStore(join(dir, 'b', 'agent-session-attachments'), {
    hasSession: () => true
  })
  const bytes = [
    'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGP4yMkgynAKAAbjAdqDwba7AAAAAElFTkSuQmCC',
    'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGP4yMkoyngKAAbpAdzvAnonAAAAAElFTkSuQmCC'
  ].map((data) => Buffer.from(data, 'base64'))
  const images = await Promise.all(
    Array.from({ length: second ? 7 : 2 }, async (_, i) => {
      const buffer = bytes[i % 2]!
      const name = `private-${i}.png`
      return { path: await host.storeFile(name, buffer), name, bytes: buffer.length }
    })
  )
  const member = {
    environmentId: 'env_b',
    botId: bot.bot.id,
    name: 'Docs',
    computer: 'B',
    chatSessionId: chat,
    joinedAfter: 0,
    agent: 'claude' as const,
    avatar: null
  }
  const claims: string[] = []
  ensureAgentSessionAttachmentClaimTables(b.db.db)
  const receive = () =>
    setAgentSessionAttachmentWriter(peer, async (effect) => {
      applyJournalWriterEffect(b.db.db, join(dir, 'b'), effect)
      if (effect.kind === 'claim') {
        claims.push(effect.claim.sessionId)
      }
    })
  const call = transport.call
  const wire: unknown[] = []
  let fault: 'lost' | 'plain' | 'upload' | undefined
  vi.spyOn(transport, 'call').mockImplementation(async (...args) => {
    const [, method, params] = args
    if (
      method.startsWith('agentSessionAttachment.') ||
      method === 'orchestration.peerMailDeliver'
    ) {
      receive()
    }
    if (method === 'agentSessionAttachment.uploadAppend' && fault === 'upload') {
      fault = undefined
      throw new Error('Upload timed out')
    }
    const result = await call(...args)
    if (method === 'orchestration.peerMailDeliver') {
      wire.push(params)
      if (fault === 'lost') {
        throw new Error('Delivery timed out')
      }
      if (fault === 'plain' && result.ok) {
        return { ...result, result: { message: {} } }
      }
    }
    return result
  })
  let serial = 0
  const post = async (picks: number[], mixed = false, text = 'Read this') => {
    setAgentSessionAttachmentStore(host)
    const id = `post-${++serial}`
    const members = mixed
      ? [{ ...member, name: 'Missing', botId: 'gone', chatSessionId: 'missing-chat' }, member]
      : [member]
    if (second) {
      members.push({
        ...member,
        name: otherBot.name,
        botId: otherBot.id,
        chatSessionId: otherChat
      })
    }
    const group: BotGroup = {
      id: 'group-1',
      name: 'Crew',
      hostId: 'local',
      revision: 1,
      folder: 'group-crew',
      folderWorkspaceId: 'home-1',
      createdAt: 1,
      members: [{ botId: 'local', sessionId: 'local-seat' }],
      remoteMembers: members,
      replyMode: { kind: 'all' }
    }
    groups.store.put(group)
    const input = {
      id,
      groupId: group.id,
      author: { kind: 'owner' as const },
      text,
      images: picks.map((i) => images[i]!),
      createdAt: serial,
      turns: []
    }
    const history = [
      {
        ...input,
        id: 'older',
        sequence: 1,
        images: [images[1]!],
        text: images[1]!.path,
        remoteAsks: []
      }
    ]
    const remote = remoteAsksFor(
      group,
      members.map(botGroupRemoteKey),
      history,
      new Map(),
      input,
      group.name,
      () => null
    )!
    const stored = groups.store.append({ ...input, remoteAsks: remote.asks })
    await deliverRemoteAsks(groups, stored, remote.bodies)
    await deliverRemoteAsks(groups, stored, null)
    return groups.store.message(id)!.remoteAsks!
  }
  return {
    chat,
    otherChat,
    claims,
    post,
    bytes,
    images,
    wire,
    peer,
    call,
    fail: (mode: typeof fault) => {
      fault = mode
    }
  }
}
