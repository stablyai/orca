// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT } from '#shared/agent-session/agent-session-attachments'
import { SendParams } from '#shared/rpc-contract/structured-agent-session/structured-agent-session-params'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { RuntimeStatus } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  cleanupCreateMessageFixture,
  mocks,
  resetCreateMessageFixture,
  submission
} from '../launch/structured-agent-session-launch-create-message.test-fixture'
import { getStructuredAgentSessionPendingSends } from '@/lib/agent-session/messaging/structured-agent-session-pending-sends'
import {
  compatibilityEntry,
  runtimeCompatibilityChecks
} from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import {
  resetPartialNoteImageRetriesForTests,
  summarizeDeliveredNoteReference
} from './partial-note-image-retry'
import { formatCrossWorkspaceNotesPrompt } from './cross-workspace-notes-context'
import { sendMessageToAgent, type StructuredNoteImageUploadDeps } from './agent-message-send'

const REMOTE_ENV_ID = 'env-1'
const REMOTE_TARGET = { kind: 'environment', environmentId: REMOTE_ENV_ID } as const
const REMOTE_OWNER = {
  kind: 'runtime-session',
  environmentId: REMOTE_ENV_ID,
  sessionId: 'sess-remote-1',
  pairingRevision: 1
} as const
const UPLOAD_TARGET = {
  environmentId: REMOTE_ENV_ID,
  sessionId: 'sess-remote-1',
  expectedEnvironmentPairingRevision: 1,
  expectedEnvironmentRuntimeId: 'rt-1'
} as const

function historyReply(params: unknown) {
  const sessionId =
    params &&
    typeof params === 'object' &&
    'sessionId' in params &&
    typeof params.sessionId === 'string'
      ? params.sessionId
      : 'sess-remote-1'
  const cursor = { epoch: 'epoch-1', sequence: 0 }
  return {
    ok: true,
    page: {
      sessionId,
      epoch: cursor.epoch,
      fence: 1,
      direction: 'tail',
      items: [],
      removedItemIds: [],
      submissions: [],
      window: { oldest: null, newest: null, nextCursor: cursor },
      liveCursor: cursor,
      hasOlder: false,
      hasNewer: false,
      latestTurn: null
    }
  }
}

function acceptSendRpc(params: unknown) {
  const send = SendParams.parse(params)
  const clientMessageId = send.envelope.clientOperationId
  return { ok: true, value: { clientMessageId, submission: submission(clientMessageId) } }
}

describe('partial-note-image-retry', () => {
  let restore: (() => void) | undefined

  beforeEach(() => {
    restore = resetCreateMessageFixture()
    resetPartialNoteImageRetriesForTests()
    const remoteStatus: RuntimeStatus = {
      runtimeId: 'rt-1',
      rendererGraphEpoch: 1,
      graphStatus: 'ready',
      authoritativeWindowId: null,
      liveTabCount: 0,
      liveLeafCount: 0,
      capabilities: [],
      hostPlatform: 'linux'
    }
    runtimeCompatibilityChecks.set(REMOTE_ENV_ID, compatibilityEntry(remoteStatus))
    mocks.call.mockImplementation(async (_target, method, params) => {
      if (method === 'agentSession.history') {
        return historyReply(params)
      }
      if (method === 'agentSession.send') {
        return acceptSendRpc(params)
      }
      throw new Error(`unexpected method ${method}`)
    })
  })

  afterEach(() => {
    resetPartialNoteImageRetriesForTests()
    runtimeCompatibilityChecks.clear()
    cleanupCreateMessageFixture(restore)
  })

  it('summarizes both plain and cross-workspace note prompts into a concise reference', () => {
    expect(summarizeDeliveredNoteReference('## Design Feedback: /billing\n\nFix the header')).toBe(
      'Design Feedback: /billing'
    )
    expect(
      summarizeDeliveredNoteReference(
        '[Source workspace context]\nWorkspace: feature-ui (id: repo::/tmp/wt)\nBranch: feat/ui\n\n## Design Feedback: /settings\n\nAdjust spacing'
      )
    ).toBe('Design Feedback: /settings (feature-ui)')
  })

  it('retries only missing screenshots without repeating note text, skips RPC when zero upload, and clears once all land', async () => {
    const batchPrompt =
      '## Design Feedback: /billing\n\nFix button padding in /tmp/s1.png /tmp/s2.png /tmp/s3.png'
    const uploadedBatches: string[][] = []
    let attempt = 0
    const deps: StructuredNoteImageUploadDeps = {
      resolveOwner: ({ sessionId }) => ({ ...REMOTE_OWNER, sessionId }),
      prepareUpload: async () => ({ ok: true, target: UPLOAD_TARGET }),
      uploadPaths: async (paths) => {
        uploadedBatches.push([...paths])
        attempt += 1
        if (attempt === 1) {
          return {
            uploaded: [{ sourcePath: '/tmp/s1.png', path: '/remote/s1.png' }],
            skipped: [],
            failed: [
              { sourcePath: '/tmp/s2.png', reason: 'timeout' },
              { sourcePath: '/tmp/s3.png', reason: 'timeout' }
            ]
          }
        }
        if (attempt === 2) {
          return {
            uploaded: [{ sourcePath: '/tmp/s2.png', path: '/remote/s2.png' }],
            skipped: [],
            failed: [{ sourcePath: '/tmp/s3.png', reason: 'still flaky' }]
          }
        }
        if (attempt === 3) {
          return {
            uploaded: [],
            skipped: [],
            failed: [{ sourcePath: '/tmp/s3.png', reason: 'still down' }]
          }
        }
        return {
          uploaded: [{ sourcePath: '/tmp/s3.png', path: '/remote/s3.png' }],
          skipped: [],
          failed: []
        }
      }
    }
    const batchArgs: Parameters<typeof sendMessageToAgent>[0] = {
      worktreeId: 'workspace-1',
      target: {
        kind: 'structured-session',
        sessionId: 'sess-retry-flow',
        runtimeTarget: REMOTE_TARGET
      },
      prompt: batchPrompt,
      imagePaths: ['/tmp/s1.png', '/tmp/s2.png', '/tmp/s3.png'],
      sourceHostId: LOCAL_EXECUTION_HOST_ID
    }

    expect(await sendMessageToAgent(batchArgs, deps)).toEqual({
      status: 'sent-without-all-images'
    })
    expect(await sendMessageToAgent(batchArgs, deps)).toEqual({
      status: 'sent-without-all-images'
    })
    expect(await sendMessageToAgent(batchArgs, deps)).toEqual({
      status: 'sent-without-all-images'
    })
    expect(await sendMessageToAgent(batchArgs, deps)).toEqual({ status: 'sent' })
    expect(uploadedBatches).toEqual([
      ['/tmp/s1.png', '/tmp/s2.png', '/tmp/s3.png'],
      ['/tmp/s2.png', '/tmp/s3.png'],
      ['/tmp/s3.png'],
      ['/tmp/s3.png']
    ])

    const sentBlocks = mocks.call.mock.calls
      .filter(([, method]) => method === 'agentSession.send')
      .map(([, , params]) => SendParams.parse(params).body.blocks)
    // Attempt 3 uploaded zero images so it skips agentSession.send instead of spamming duplicate text.
    expect(sentBlocks).toHaveLength(3)
    expect(sentBlocks[1]).toEqual([
      {
        type: 'text',
        text: [
          'Follow-up screenshots for the previously sent notes (Design Feedback: /billing):',
          '- /remote/s2.png (replaces /tmp/s2.png)',
          '',
          'Note: Some screenshots could not be attached and their local paths above are not accessible from this host:',
          '- /tmp/s3.png (still flaky)'
        ].join('\n')
      },
      { type: 'image-ref', path: '/remote/s2.png' }
    ])
    expect(sentBlocks[2]).toEqual([
      {
        type: 'text',
        text: 'Follow-up screenshots for the previously sent notes (Design Feedback: /billing):\n- /remote/s3.png (replaces /tmp/s3.png)'
      },
      { type: 'image-ref', path: '/remote/s3.png' }
    ])
    expect(getStructuredAgentSessionPendingSends('sess-retry-flow')).toEqual([])

    // Sending the same prompt to a different destination still delivers the full notes (per-session ledger).
    mocks.call.mockClear()
    const otherTargetResult = await sendMessageToAgent(
      {
        ...batchArgs,
        target: {
          kind: 'structured-session',
          sessionId: 'sess-other',
          runtimeTarget: REMOTE_TARGET
        }
      },
      {
        resolveOwner: ({ sessionId }) => ({ ...REMOTE_OWNER, sessionId }),
        prepareUpload: async () => ({ ok: true, target: UPLOAD_TARGET }),
        uploadPaths: async (paths) => ({
          uploaded: paths.map((sourcePath) => ({
            sourcePath,
            path: sourcePath.replace('/tmp/', '/remote/')
          })),
          skipped: [],
          failed: []
        })
      }
    )
    expect(otherTargetResult).toEqual({ status: 'sent' })
    const otherSend = mocks.call.mock.calls.find(([, method]) => method === 'agentSession.send')
    expect(SendParams.parse(otherSend![2]).body.blocks[0]).toEqual({
      type: 'text',
      text: '## Design Feedback: /billing\n\nFix button padding in /remote/s1.png /remote/s2.png /remote/s3.png'
    })
  })

  it('retries only missing screenshots after the workspace context changes, but sends edited notes in full', async () => {
    const paths = ['/tmp/c1.png', '/tmp/c2.png']
    const uploadedBatches: string[][] = []
    const deps: StructuredNoteImageUploadDeps = {
      resolveOwner: ({ sessionId }) => ({ ...REMOTE_OWNER, sessionId }),
      prepareUpload: async () => ({ ok: true, target: UPLOAD_TARGET }),
      uploadPaths: async (batch) => {
        uploadedBatches.push([...batch])
        const failed = uploadedBatches.length === 1 ? batch.slice(1) : []
        return {
          uploaded: batch
            .filter((path) => !failed.includes(path))
            .map((sourcePath) => ({ sourcePath, path: sourcePath.replace('/tmp/', '/remote/') })),
          skipped: [],
          failed: failed.map((sourcePath) => ({ sourcePath, reason: 'timeout' }))
        }
      }
    }
    const send = (noteContent: string, agent: string, status: 'working' | 'waiting') =>
      sendMessageToAgent(
        {
          worktreeId: 'workspace-1',
          target: {
            kind: 'structured-session',
            sessionId: 'sess-context',
            runtimeTarget: REMOTE_TARGET
          },
          prompt: formatCrossWorkspaceNotesPrompt(noteContent, {
            worktreeId: 'workspace-1',
            workspaceName: 'feature-ui',
            sourceAgents: [agent],
            botItem: { number: 7, title: 'Billing', status }
          }),
          noteContent,
          imagePaths: paths,
          sourceHostId: LOCAL_EXECUTION_HOST_ID
        },
        deps
      )
    const sentTexts = () =>
      mocks.call.mock.calls
        .filter(([, method]) => method === 'agentSession.send')
        .map(([, , params]) => SendParams.parse(params).body.blocks[0])

    const notes = '## Design Feedback: /billing\n\nFix padding'
    expect(await send(notes, 'Claude', 'working')).toEqual({ status: 'sent-without-all-images' })
    expect(await send(notes, 'Renamed tab', 'waiting')).toEqual({ status: 'sent' })
    expect(uploadedBatches).toEqual([paths, ['/tmp/c2.png']])
    expect(sentTexts()[1]).toEqual({
      type: 'text',
      text: 'Follow-up screenshots for the previously sent notes (Design Feedback: /billing (feature-ui)):\n- /remote/c2.png (replaces /tmp/c2.png)'
    })

    uploadedBatches.length = 0
    expect(await send(`${notes} again`, 'Claude', 'working')).toEqual({
      status: 'sent-without-all-images'
    })
    expect(await send(`${notes} on mobile`, 'Claude', 'working')).toEqual({ status: 'sent' })
    expect(uploadedBatches).toEqual([paths, paths])
    expect(sentTexts()[3]).toMatchObject({ text: expect.stringContaining('Fix padding on mobile') })
  })

  it('keeps annotations on older hosts, prevents retry text re-sends while unsupported, and sends only missing screenshots after upgrade', async () => {
    const prompt = '## Design Feedback: /settings\n\nCheck /tmp/shot-1.png'
    const baseArgs: Parameters<typeof sendMessageToAgent>[0] = {
      worktreeId: 'workspace-1',
      target: {
        kind: 'structured-session',
        sessionId: 'sess-old-host',
        runtimeTarget: REMOTE_TARGET
      },
      prompt,
      imagePaths: ['/tmp/shot-1.png'],
      sourceHostId: LOCAL_EXECUTION_HOST_ID
    }
    const unsupportedDeps: StructuredNoteImageUploadDeps = {
      resolveOwner: ({ sessionId }) => ({ ...REMOTE_OWNER, sessionId }),
      prepareUpload: async () => ({ ok: false, notice: 'Update Orca on this host' })
    }

    // Attempt 1: sends text with fallback note, keeps annotations with unsupported code.
    expect(await sendMessageToAgent(baseArgs, unsupportedDeps)).toEqual({
      status: 'sent-without-all-images',
      code: 'host-image-upload-unsupported'
    })
    expect(
      mocks.call.mock.calls.filter(([, method]) => method === 'agentSession.send')
    ).toHaveLength(1)

    // Attempt 2: retrying while host is still unsupported must not loop or re-send text.
    mocks.call.mockClear()
    expect(await sendMessageToAgent(baseArgs, unsupportedDeps)).toEqual({
      status: 'sent-without-all-images',
      code: 'host-image-upload-unsupported'
    })
    expect(
      mocks.call.mock.calls.filter(([, method]) => method === 'agentSession.send')
    ).toHaveLength(0)
    expect(getStructuredAgentSessionPendingSends('sess-old-host')).toEqual([])

    // Attempt 3: once host supports uploads, retry sends only the missing screenshot and clears annotations.
    const afterUpgrade = await sendMessageToAgent(baseArgs, {
      resolveOwner: ({ sessionId }) => ({ ...REMOTE_OWNER, sessionId }),
      prepareUpload: async () => ({ ok: true, target: UPLOAD_TARGET }),
      uploadPaths: async (paths) => ({
        uploaded: paths.map((sourcePath) => ({ sourcePath, path: '/remote/shot-1.png' })),
        skipped: [],
        failed: []
      })
    })
    expect(afterUpgrade).toEqual({ status: 'sent' })
    const upgradeSends = mocks.call.mock.calls.filter(
      ([, method]) => method === 'agentSession.send'
    )
    expect(upgradeSends).toHaveLength(1)
    expect(SendParams.parse(upgradeSends[0][2]).body.blocks).toEqual([
      {
        type: 'text',
        text: 'Follow-up screenshots for the previously sent notes (Design Feedback: /settings):\n- /remote/shot-1.png (replaces /tmp/shot-1.png)'
      },
      { type: 'image-ref', path: '/remote/shot-1.png' }
    ])
  })

  it('recovers screenshots beyond the 20-image cap via retry without re-sending note text on both same-host and paired-host sends', async () => {
    const allPaths = Array.from(
      { length: AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT + 2 },
      (_, index) => `/tmp/overflow-${index + 1}.png`
    )
    const firstBatch = allPaths.slice(0, AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT)
    const overflow = allPaths.slice(AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT)

    // 1. Same-host send with 22 screenshots sends first 20 + overflow note, then retry sends only 21..22.
    const sameHostArgs: Parameters<typeof sendMessageToAgent>[0] = {
      worktreeId: 'workspace-1',
      target: {
        kind: 'structured-session',
        sessionId: 'sess-same-host-overflow',
        runtimeTarget: { kind: 'local' }
      },
      prompt: '## Design Feedback: /gallery\n\nCheck every card screenshot',
      imagePaths: allPaths,
      sourceHostId: LOCAL_EXECUTION_HOST_ID
    }
    expect(await sendMessageToAgent(sameHostArgs)).toEqual({ status: 'sent-without-all-images' })
    expect(await sendMessageToAgent(sameHostArgs)).toEqual({ status: 'sent' })

    const sameHostBlocks = mocks.call.mock.calls
      .filter(([, method]) => method === 'agentSession.send')
      .map(([, , params]) => SendParams.parse(params).body.blocks)
    expect(sameHostBlocks).toHaveLength(2)
    expect(sameHostBlocks[0]).toEqual([
      {
        type: 'text',
        text: [
          '## Design Feedback: /gallery\n\nCheck every card screenshot',
          '',
          'Note: Some screenshots were not attached because of the 20-image per-message limit:',
          `- ${overflow[0]}`,
          `- ${overflow[1]}`
        ].join('\n')
      },
      ...firstBatch.map((path) => ({ type: 'image-ref' as const, path }))
    ])
    expect(sameHostBlocks[1]).toEqual([
      {
        type: 'text',
        text: [
          'Follow-up screenshots for the previously sent notes (Design Feedback: /gallery):',
          `- ${overflow[0]}`,
          `- ${overflow[1]}`
        ].join('\n')
      },
      ...overflow.map((path) => ({ type: 'image-ref' as const, path }))
    ])

    // 2. Paired-host send with 22 screenshots uploads only first 20 (with 1 failure + 2 overflow),
    //    then retry uploads only the 3 missing paths without re-sending the note body.
    mocks.call.mockClear()
    const uploadedBatches: string[][] = []
    let attempt = 0
    const pairedDeps: StructuredNoteImageUploadDeps = {
      resolveOwner: ({ sessionId }) => ({ ...REMOTE_OWNER, sessionId }),
      prepareUpload: async () => ({ ok: true, target: UPLOAD_TARGET }),
      uploadPaths: async (paths) => {
        uploadedBatches.push([...paths])
        attempt += 1
        if (attempt === 1) {
          const succeeded = paths.slice(0, -1)
          const failedPath = paths.at(-1) ?? ''
          return {
            uploaded: succeeded.map((sourcePath) => ({
              sourcePath,
              path: sourcePath.replace('/tmp/', '/remote/')
            })),
            skipped: [],
            failed: [{ sourcePath: failedPath, reason: 'transient error' }]
          }
        }
        return {
          uploaded: paths.map((sourcePath) => ({
            sourcePath,
            path: sourcePath.replace('/tmp/', '/remote/')
          })),
          skipped: [],
          failed: []
        }
      }
    }
    const pairedArgs: Parameters<typeof sendMessageToAgent>[0] = {
      worktreeId: 'workspace-1',
      target: {
        kind: 'structured-session',
        sessionId: 'sess-paired-overflow',
        runtimeTarget: REMOTE_TARGET
      },
      prompt: '## Design Feedback: /checkout\n\nCheck full checkout flow',
      imagePaths: allPaths,
      sourceHostId: LOCAL_EXECUTION_HOST_ID
    }
    expect(await sendMessageToAgent(pairedArgs, pairedDeps)).toEqual({
      status: 'sent-without-all-images'
    })
    expect(await sendMessageToAgent(pairedArgs, pairedDeps)).toEqual({ status: 'sent' })

    const failedFromFirstBatch = firstBatch.at(-1) ?? ''
    expect(uploadedBatches).toEqual([firstBatch, [failedFromFirstBatch, ...overflow]])
    const pairedBlocks = mocks.call.mock.calls
      .filter(([, method]) => method === 'agentSession.send')
      .map(([, , params]) => SendParams.parse(params).body.blocks)
    expect(pairedBlocks).toHaveLength(2)
    expect(pairedBlocks[0][0]).toEqual({
      type: 'text',
      text: [
        '## Design Feedback: /checkout\n\nCheck full checkout flow',
        '',
        'Note: Some screenshots could not be attached and their local paths above are not accessible from this host:',
        `- ${failedFromFirstBatch} (transient error)`,
        `- ${overflow[0]} (exceeds 20-image per-message limit)`,
        `- ${overflow[1]} (exceeds 20-image per-message limit)`
      ].join('\n')
    })
    expect(pairedBlocks[0].slice(1)).toHaveLength(AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT - 1)
    expect(pairedBlocks[1]).toEqual([
      {
        type: 'text',
        text: [
          'Follow-up screenshots for the previously sent notes (Design Feedback: /checkout):',
          `- ${failedFromFirstBatch.replace('/tmp/', '/remote/')} (replaces ${failedFromFirstBatch})`,
          `- ${overflow[0].replace('/tmp/', '/remote/')} (replaces ${overflow[0]})`,
          `- ${overflow[1].replace('/tmp/', '/remote/')} (replaces ${overflow[1]})`
        ].join('\n')
      },
      { type: 'image-ref', path: failedFromFirstBatch.replace('/tmp/', '/remote/') },
      { type: 'image-ref', path: overflow[0].replace('/tmp/', '/remote/') },
      { type: 'image-ref', path: overflow[1].replace('/tmp/', '/remote/') }
    ])
  })
})
