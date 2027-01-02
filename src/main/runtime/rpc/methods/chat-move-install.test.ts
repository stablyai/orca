import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  chatMovePath,
  discardChatFile,
  importChatFile,
  stageChatChunk
} from '../../../native-chat/agent-session-journal/forks/chat-move-file'
import type { RpcContext } from '../core'
import { copyMovedChat, installBotChat, keepBotChat } from './chat-move-install'

const mocks = vi.hoisted(() => ({
  host: vi.fn(),
  prepare: vi.fn(),
  commit: vi.fn()
}))

vi.mock('./structured-sessions/creation/structured-agent-session-gate', () => ({
  requireInstalledStructuredHost: mocks.host,
  structuredCallerFor: () => ({ callerKey: 'person' }),
  requireStructuredAgentAudience: () => {}
}))

vi.mock('./structured-sessions/creation/structured-agent-session-create', () => ({
  prepareStructuredAgentSessionCreateForWorktree: mocks.prepare,
  commitStructuredAgentSessionCreate: mocks.commit
}))

describe('copyMovedChat', () => {
  let root: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'chat-move-copy-'))
    mocks.host.mockReset()
    mocks.prepare.mockReset()
    mocks.commit.mockReset()
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('keeps the renamed inbound chat file registered across preparation so concurrent cleanup cannot delete it', async () => {
    const sourceSessionId = 'chat-source'
    const targetSessionId = randomUUID()
    const installationId = randomUUID()
    const host = {
      serialize: async (_id: string, fn: () => Promise<unknown>) => fn(),
      deps: {
        agents: { definition: () => undefined },
        store: {
          getConversation: () => ({
            provider: 'claude',
            conversationName: 'Moved chat',
            options: null,
            location: { workspaceId: 'ws-1' }
          }),
          chatMove: (id: string) =>
            id === sourceSessionId
              ? {
                  installationId,
                  targetInstallationId: randomUUID(),
                  sessionId: sourceSessionId,
                  targetSessionId,
                  label: 'Desk Mac',
                  state: 'moved'
                }
              : undefined,
          deletedChats: { hasSession: () => false },
          getRecord: () => undefined
        },
        journalDatabase: {
          stateDirectory: root,
          prepareForkCopy: async ({ source }: { source: { path: string } }) => {
            const payload = Buffer.from('journal-bytes')
            await writeFile(source.path, payload)
            return {
              position: { proof: 'proof-1' },
              next: async () => ({
                kind: 'complete',
                file: { byteLength: payload.length },
                refs: { uploads: new Set<string>(), visuals: new Set<string>() }
              }),
              close: async () => {}
            }
          }
        }
      }
    }
    mocks.host.mockResolvedValue(host)

    // Another chat's first inbound chunk triggers removeUnusedTransfers while copy preparation awaits.
    const otherBytes = Buffer.from('other-transfer')
    const otherFile = {
      id: randomUUID(),
      byteLength: otherBytes.length,
      sha256: createHash('sha256').update(otherBytes).digest('hex')
    }
    mocks.prepare.mockImplementation(async () => {
      await stageChatChunk(root, otherFile, 0, otherBytes.toString('base64'))
      return { attachParams: {} }
    })

    let readBytes = 0
    mocks.commit.mockImplementation(async ({ prepared }) => {
      const moveFile = prepared.attachParams.move.file
      return importChatFile(root, moveFile, async () => {
        const content = await readFile(chatMovePath(root, moveFile, 'in'))
        readBytes = content.length
        return { ok: true }
      })
    })

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: copyMovedChat only forwards ctx to mocked create helpers
    const ctx = { runtime: {}, callerScope: {} } as unknown as RpcContext
    const copyId = await copyMovedChat(
      ctx,
      { action: 'copy', sessionId: sourceSessionId, targetSessionId },
      new AbortController().signal
    )

    expect(copyId).toMatch(/^copy-/)
    expect(readBytes).toBeGreaterThan(0)
    expect(await readdir(join(root, 'chat-moves'))).toEqual([`in-${otherFile.id}`])
  })
})

// Until a bot's chat is installed, its kept file is the only copy on this computer.
it("keeps a bot's chat through a clean-up and a failed install", async () => {
  const root = await mkdtemp(join(tmpdir(), 'bot-chat-'))
  try {
    mocks.prepare.mockReset().mockResolvedValue({ attachParams: {} })
    mocks.commit.mockReset()
    const answers = { chat: 'absent' }
    const checkReceivedChat = vi.fn(async () => {})
    const to = join(root, 'arriving', 'chats', 'one')
    const keepChat = (_move: string, _chat: unknown, take: (to: string) => Promise<void>) =>
      take(to)
    const host = {
      serialize: async (_id: string, run: () => Promise<unknown>) => run(),
      deps: {
        store: { moveChat: async () => answers.chat },
        journalDatabase: { stateDirectory: root, checkReceivedChat }
      }
    }
    mocks.host.mockResolvedValue(host)
    const ids = { ids: {}, numbers: { 3: 5 }, events: 100 }
    const botItems = {
      existingStore: async () => ({
        movedItemIds: async (move: string) => (move === chat.botMove ? ids : null)
      })
    }
    const parts = { bots: { botItems, records: { arrivals: { keepChat } } } }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these calls read only the arrivals and the mocked host
    const ctx = { runtime: { parts } } as unknown as RpcContext
    const piece = (text: string) => {
      const bytes = Buffer.from(text)
      const sha256 = createHash('sha256').update(bytes).digest('hex')
      return { id: randomUUID(), byteLength: bytes.length, sha256 }
    }
    const receive = async (text: string) => {
      const file = piece(text)
      await stageChatChunk(root, file, 0, Buffer.from(text).toString('base64'))
      return file
    }
    const chat = {
      sessionId: randomUUID(),
      botMove: randomUUID(),
      copy: 1,
      installationId: randomUUID(),
      targetInstallationId: randomUUID(),
      targetSessionId: randomUUID(),
      file: await receive('rows'),
      label: 'MacBook',
      worktree: 'id:none',
      agent: 'claude' as const
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: keeping a chat reads only the host's database here
    const keep = () => keepBotChat(ctx, host as never, chat)
    checkReceivedChat.mockRejectedValueOnce(new Error('chat_move_invalid_file'))
    await expect(keep()).rejects.toThrow('chat_move_invalid_file')
    await expect(readFile(to)).rejects.toThrow('ENOENT')
    await keep()
    await discardChatFile(root, chat.file)

    const importing = (end: () => unknown) =>
      mocks.commit.mockImplementation(({ prepared }) => {
        const { file, items } = prepared.attachParams.move
        expect(items).toEqual(ids)
        return importChatFile(root, file, async () => {
          expect(await readFile(chatMovePath(root, file, 'in'), 'utf8')).toBe('rows')
          return end()
        })
      })
    importing(() => {
      throw new Error('disk full')
    })
    const install = () => installBotChat(ctx, chat, to, 'id:folder:home')
    await expect(install()).rejects.toThrow('disk full')
    await receive('another chat')
    importing(() => ({ ok: true }))
    await install()
    answers.chat = 'arrived'
    await install()
    expect(mocks.commit).toHaveBeenCalledTimes(2)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
