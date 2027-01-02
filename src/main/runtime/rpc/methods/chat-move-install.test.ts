import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  chatMovePath,
  importChatFile,
  stageChatChunk
} from '../../../native-chat/agent-session-journal/forks/chat-move-file'
import type { RpcContext } from '../core'
import { copyMovedChat } from './chat-move-install'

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
