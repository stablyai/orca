import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SharedBotHosts } from '../../bots/shared-with-me/shared-bot-hosts'
import { setSharedHostsOwner } from '../runtime-environments/requests/runtime-environment-shared-hosts'
import nacl from 'tweetnacl'
import { openBotTeamShareHeldMessage } from '../../../shared/bots/bot-team-share-seal'
import {
  SHARED_BOT_HOST_ERRORS,
  SHARED_HOSTS_HOLD_WHILE_AWAY
} from '../../../shared/bots/shared-bot-hosts'
import { structuredAgentSessionMessageSendMutation } from '../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { NODE_PAIRED_E2EE_PRIMITIVES } from '../../../shared/remote-runtime/e2ee/node/paired-e2ee-node-primitives'
import type { ConnectorShareHoldRequest } from '../../../shared/connector-share-contract'
import { AGENT_SESSION_ATTACHMENT_CHUNK_BYTES } from '../../../shared/agent-session/agent-session-attachments'
import { mapWithAttachmentConcurrency } from '../../../shared/agent-session/agent-session-attachment-upload-pipeline'
import {
  uploadBufferToAgentSessionAttachments,
  uploadBufferWith,
  type AgentSessionAttachmentCall
} from './agent-session-attachment-upload'

// Every paired-server path starts by resolving its selector in the registry.
const paired = vi.hoisted(() => ({ resolve: vi.fn() }))
vi.mock('../../../shared/remote-runtime/host-store/runtime-environment-store', () => ({
  resolveEnvironment: paired.resolve
}))

const dirs: string[] = []
afterEach(() => {
  setSharedHostsOwner(null)
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

const HOST = nacl.box.keyPair()
const HOST_KEY = Buffer.from(HOST.publicKey).toString('base64')

async function awayHost(hostKey?: string) {
  const userDataPath = mkdtempSync(join(tmpdir(), 'shared-attachments-'))
  dirs.push(userDataPath)
  const holds: ConnectorShareHoldRequest[] = []
  const hosts = new SharedBotHosts({
    userDataPath,
    account: () => 'ada',
    cloud: () => ({
      mine: async () => ({
        ok: true,
        value: {
          v: 1,
          shares: [
            {
              shareId: 'share-1',
              botId: 'bot-1',
              botName: 'Ivy',
              ownerName: 'Jinwoo Hong',
              hostOnline: false,
              state: 'ready',
              ...(hostKey ? { hostKey } : {}),
              held: []
            }
          ]
        }
      }),
      accept: async () => ({ ok: true, value: { status: 'queued' } }),
      decline: async () => ({ ok: true, value: { status: 'declined' } }),
      hold: async (_shareId, request) => {
        holds.push(request)
        return { ok: true, value: { status: 'held' } }
      }
    }),
    publish: () => {}
  })
  setSharedHostsOwner(hosts)
  await hosts.refresh()
  hosts.stop()
  return { hosts, userDataPath, holds }
}

describe('attachment uploads to a shared agent’s host', () => {
  // Held sends are off while SHARED_HOSTS_HOLD_WHILE_AWAY is: this runs again when it is on.
  it.skipIf(!SHARED_HOSTS_HOLD_WHILE_AWAY)(
    'are kept here for a chat whose message will be held, and sealed into that message',
    async () => {
      const { hosts, userDataPath, holds } = await awayHost(HOST_KEY)
      const environmentId = hosts.views()[0]!.environmentId
      const upload = {
        environmentId,
        sessionId: 'chat-0001',
        expectedEnvironmentRuntimeId: 'r',
        userDataPath
      }
      const stored = await uploadBufferToAgentSessionAttachments(
        upload,
        'shot.png',
        Buffer.from('png bytes')
      )
      const sent = await hosts.answerHere(
        environmentId,
        'agentSession.send',
        structuredAgentSessionMessageSendMutation({
          sessionId: 'chat-0001',
          clientOperationId: 'm1',
          expectedRuntimeFence: null,
          body: {
            kind: 'message',
            role: 'user',
            blocks: [
              { type: 'text', text: 'See this' },
              { type: 'image-ref', path: stored.path }
            ]
          }
        }),
        () => Promise.reject(new Error('no host here'))
      )
      expect(sent?.ok ? null : sent?.error.code).toBe(SHARED_BOT_HOST_ERRORS.held)
      const opened = openBotTeamShareHeldMessage(NODE_PAIRED_E2EE_PRIMITIVES, {
        hostSecretKey: HOST.secretKey,
        hostKey: HOST_KEY,
        sealed: holds[0]!.sealed,
        expect: { shareId: 'share-1', botId: 'bot-1', clientMessageId: 'm1' }
      })
      expect(opened?.text).toBe('See this')
      expect(opened?.attachments).toEqual([
        { name: 'shot.png', contentBase64: Buffer.from('png bytes').toString('base64') }
      ])
      // Past one held message's budget it is refused before a byte is kept.
      await expect(
        uploadBufferToAgentSessionAttachments(upload, 'big.bin', Buffer.alloc(800 * 1024))
      ).rejects.toThrow('Too large to hold')
      expect(paired.resolve).not.toHaveBeenCalled()
    }
  )
})

function readNumberField(params: unknown, key: string): number {
  if (typeof params === 'object' && params !== null && key in params) {
    const value = Reflect.get(params, key)
    if (typeof value === 'number') {
      return value
    }
  }
  throw new Error(`Expected numeric ${key}`)
}

function readStringField(params: unknown, key: string): string {
  if (typeof params === 'object' && params !== null && key in params) {
    const value = Reflect.get(params, key)
    if (typeof value === 'string') {
      return value
    }
  }
  throw new Error(`Expected string ${key}`)
}

describe('attachment upload pipelining and file concurrency', () => {
  it('pipelines up to 4 uploadAppend RPCs in flight when pipelined is enabled and stays serial when disabled', async () => {
    const runWithPipelining = async (pipelined: boolean) => {
      const buffer = Buffer.alloc(AGENT_SESSION_ATTACHMENT_CHUNK_BYTES * 6, 0x61)
      let activeAppends = 0
      let peakAppends = 0
      const dispatchedOffsets: number[] = []
      const pendingResolvers: (() => void)[] = []

      const call: AgentSessionAttachmentCall = async (method, params, _abort, onDispatched) => {
        if (method === 'agentSessionAttachment.uploadStart') {
          return { uploadId: 'u-1' }
        }
        if (method === 'agentSessionAttachment.uploadAppend') {
          const offset = readNumberField(params, 'offset')
          // Simulate slower async pre-dispatch preparation on earlier chunks; transport dispatch
          // must still stay strictly ordered before the next chunk begins.
          const prepDelayMs = offset === 0 ? 15 : 1
          await new Promise((resolve) => setTimeout(resolve, prepDelayMs))
          dispatchedOffsets.push(offset)
          activeAppends += 1
          peakAppends = Math.max(peakAppends, activeAppends)
          onDispatched?.()
          await new Promise<void>((resolve) => {
            pendingResolvers.push(() => {
              activeAppends -= 1
              resolve()
            })
            if (dispatchedOffsets.length === 6) {
              while (pendingResolvers.length > 0) {
                const next = pendingResolvers.shift()
                if (next) {
                  queueMicrotask(next)
                }
              }
            } else if (pendingResolvers.length >= (pipelined ? 4 : 1)) {
              const next = pendingResolvers.shift()
              if (next) {
                queueMicrotask(next)
              }
            }
          })
          return { receivedBytes: offset + AGENT_SESSION_ATTACHMENT_CHUNK_BYTES }
        }
        if (method === 'agentSessionAttachment.uploadCommit') {
          expect(activeAppends).toBe(0)
          return { path: '/stored/u-1/big.png', name: 'big.png', byteLength: buffer.byteLength }
        }
        return { aborted: true }
      }

      const committed = await uploadBufferWith(
        call,
        'chat-1',
        'big.png',
        buffer,
        undefined,
        pipelined
      )
      return { peakAppends, dispatchedOffsets, committed }
    }

    const pipelinedResult = await runWithPipelining(true)
    expect(pipelinedResult.peakAppends).toBe(4)
    expect(pipelinedResult.dispatchedOffsets).toEqual([
      0,
      AGENT_SESSION_ATTACHMENT_CHUNK_BYTES,
      AGENT_SESSION_ATTACHMENT_CHUNK_BYTES * 2,
      AGENT_SESSION_ATTACHMENT_CHUNK_BYTES * 3,
      AGENT_SESSION_ATTACHMENT_CHUNK_BYTES * 4,
      AGENT_SESSION_ATTACHMENT_CHUNK_BYTES * 5
    ])
    expect(pipelinedResult.committed.path).toBe('/stored/u-1/big.png')

    const serialResult = await runWithPipelining(false)
    expect(serialResult.peakAppends).toBe(1)
  })

  it('aborts the upload and surfaces the first chunk error during pipelined transfer', async () => {
    const buffer = Buffer.alloc(AGENT_SESSION_ATTACHMENT_CHUNK_BYTES * 5, 0x62)
    let abortedUploadId: string | null = null
    const call: AgentSessionAttachmentCall = async (method, params) => {
      if (method === 'agentSessionAttachment.uploadStart') {
        return { uploadId: 'u-err' }
      }
      if (method === 'agentSessionAttachment.uploadAppend') {
        const offset = readNumberField(params, 'offset')
        if (offset === AGENT_SESSION_ATTACHMENT_CHUNK_BYTES) {
          throw new Error('disk full on chunk 2')
        }
        return { receivedBytes: offset + AGENT_SESSION_ATTACHMENT_CHUNK_BYTES }
      }
      if (method === 'agentSessionAttachment.uploadAbort') {
        abortedUploadId = readStringField(params, 'uploadId')
        return { aborted: true }
      }
      throw new Error(`unexpected ${method}`)
    }

    await expect(
      uploadBufferWith(call, 'chat-1', 'fail.png', buffer, undefined, true)
    ).rejects.toThrow('disk full on chunk 2')
    expect(abortedUploadId).toBe('u-err')
  })

  it('runs bounded file concurrency while preserving input order when later files finish first', async () => {
    const delays = [40, 5, 25, 1, 10]
    let active = 0
    let peak = 0
    const results = await mapWithAttachmentConcurrency(
      ['a.png', 'b.png', 'c.png', 'd.png', 'e.png'],
      3,
      async (name, index) => {
        active += 1
        peak = Math.max(peak, active)
        await new Promise((resolve) => setTimeout(resolve, delays[index]))
        active -= 1
        return `stored:${name}`
      }
    )
    expect(peak).toBe(3)
    expect(results).toEqual([
      'stored:a.png',
      'stored:b.png',
      'stored:c.png',
      'stored:d.png',
      'stored:e.png'
    ])
  })
})
