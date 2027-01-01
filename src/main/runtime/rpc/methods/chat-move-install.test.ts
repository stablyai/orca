import { createHash, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  chatMovePath,
  importChatFile,
  stageChatChunk
} from '../../../native-chat/agent-session-journal/forks/chat-move-file'
import type { RpcContext } from '../core'
import { copyMovedChat, dropOtherBotChats, installBotChat, keepBotChat } from './chat-move-install'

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
describe("a bot's chat", () => {
  let root: string
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'bot-chat-'))
    mocks.prepare.mockReset().mockResolvedValue({ attachParams: {} })
    mocks.commit.mockReset()
  })
  afterEach(() => rm(root, { recursive: true, force: true }))

  const sessionId = randomUUID()
  const received = async () => {
    const id = randomUUID()
    await mkdir(join(root, 'chat-moves'), { recursive: true })
    await writeFile(join(root, 'chat-moves', `in-${id}`), 'rows')
    return {
      sessionId,
      botMove: randomUUID(),
      installationId: randomUUID(),
      targetInstallationId: randomUUID(),
      targetSessionId: randomUUID(),
      file: { id, byteLength: 4, sha256: 'a'.repeat(64) },
      label: 'MacBook',
      worktree: 'id:none',
      agent: 'claude' as const
    }
  }
  const computer = () => {
    const kept: unknown[] = []
    const answers = { chat: 'absent' }
    const arrivals = {
      chatsOf: async () => [...kept],
      keepChat: vi.fn(async (_move: string, chat: unknown) => void kept.splice(0, 1, chat))
    }
    const checkReceivedChat = vi.fn(async () => {})
    const host = {
      serialize: async (_id: string, run: () => Promise<unknown>) => run(),
      deps: {
        store: { moveChat: async () => answers.chat },
        journalDatabase: { stateDirectory: root, checkReceivedChat }
      }
    }
    mocks.host.mockResolvedValue(host)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these calls read only the arrivals and the mocked host
    const ctx = { runtime: { parts: { bots: { records: { arrivals } } } } } as unknown as RpcContext
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: keeping a chat reads only the host's database here
    return { ctx, host: host as never, arrivals, answers, checkReceivedChat }
  }
  const files = (botMove: string) => readdir(join(root, 'chat-arrivals', botMove))
  const importing = (end: () => unknown) =>
    mocks.commit.mockImplementation(({ prepared }) =>
      importChatFile(root, prepared.attachParams.move.file, async () => end())
    )

  it('is refused when it could not be installed, and two newer copies at once leave one file', async () => {
    const { ctx, host, checkReceivedChat } = computer()
    const broken = await received()
    checkReceivedChat.mockRejectedValueOnce(new Error('chat_move_invalid_file'))
    await expect(keepBotChat(ctx, host, broken)).rejects.toThrow('chat_move_invalid_file')

    const { botMove } = broken
    const copies = [await received(), await received(), await received()]
    await keepBotChat(ctx, host, { ...copies[0]!, botMove })
    await keepBotChat(ctx, host, { ...copies[0]!, botMove, label: 'Desk' })
    await Promise.all(copies.slice(1).map((copy) => keepBotChat(ctx, host, { ...copy, botMove })))
    expect(await files(botMove)).toEqual([copies[2]!.file.id])
    expect(mocks.commit).not.toHaveBeenCalled()
  })

  it('leaves no file behind that its move does not name', async () => {
    const { ctx, host, arrivals } = computer()
    const chat = await received()
    arrivals.keepChat.mockRejectedValueOnce(new Error('disk full'))
    await expect(keepBotChat(ctx, host, chat)).rejects.toThrow('disk full')
    await expect(files(chat.botMove)).rejects.toThrow('ENOENT')
    // A stop between keeping a file and naming it.
    await mkdir(join(root, 'chat-arrivals', chat.botMove), { recursive: true })
    await writeFile(join(root, 'chat-arrivals', chat.botMove, randomUUID()), 'unnamed')
    const next = { ...(await received()), botMove: chat.botMove }
    await keepBotChat(ctx, host, next)
    expect(await files(chat.botMove)).toEqual([next.file.id])
  })

  it('keeps its file through a clean-up and a failed install', async () => {
    const { ctx, host, answers } = computer()
    const chat = await received()
    await keepBotChat(ctx, host, chat)
    const other = Buffer.from('other')
    const sha256 = createHash('sha256').update(other).digest('hex')
    const file = { id: randomUUID(), byteLength: other.length, sha256 }
    await stageChatChunk(root, file, 0, other.toString('base64'))
    importing(() => {
      throw new Error('disk full')
    })
    await expect(installBotChat(ctx, chat, 'id:folder:home')).rejects.toThrow('disk full')
    expect(await readFile(join(root, 'chat-arrivals', chat.botMove, chat.file.id), 'utf8')).toBe(
      'rows'
    )
    importing(() => ({ ok: true }))
    await installBotChat(ctx, chat, 'id:folder:home')
    answers.chat = 'arrived'
    await installBotChat(ctx, chat, 'id:folder:home')
    expect(mocks.commit).toHaveBeenCalledTimes(2)
    await dropOtherBotChats(ctx, chat.botMove, [])
    await expect(files(chat.botMove)).rejects.toThrow('ENOENT')
  })
})
