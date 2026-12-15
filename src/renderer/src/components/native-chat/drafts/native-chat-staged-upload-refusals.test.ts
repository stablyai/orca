import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AGENT_SESSION_ATTACHMENT_MAX_BYTES } from '../../../../../shared/agent-session/agent-session-attachments'

vi.mock('../attachments/uploads/native-chat-attachment-owner', () => ({
  resolveNativeChatRuntimeSessionAttachmentOwner: () => ({
    kind: 'runtime-session',
    environmentId: 'env-1',
    pairingRevision: 1,
    sessionId: 'session-1'
  })
}))
import {
  failedState,
  hostAnsweredUploadError,
  readStagedUploadRefusal,
  unreachableUploadError,
  uploadResultFailureError
} from './native-chat-staged-upload-failure'
import {
  getNativeChatStagedUploadState,
  prepareStagedInputUploads,
  retryNativeChatStagedUpload,
  setNativeChatStagedUploadRetryHandler,
  setNativeChatStagedUploadState,
  type StagedUploadStore
} from './native-chat-staged-uploads'
import {
  clearStructuredAgentSessionPendingSends,
  findStructuredAgentSessionPendingSend,
  getStructuredAgentSessionPendingSends
} from '../session/structured/delivery/structured-agent-session-pending-sends'
import {
  enqueueChainedSend,
  type ChainedSendControls
} from '../session/structured/delivery/structured-agent-session-upload-queue'
import {
  nativeChatUploadDeliveryNotice,
  structuredAgentSessionDeliveryNotices
} from '../session/structured/delivery/structured-agent-session-delivery-notices'
import { takeStructuredAgentSessionSendSlot } from '../session/structured/delivery/structured-agent-session-send-slot'
import {
  buildComposerUploadNotices,
  nativeChatUploadCardMeta,
  nativeChatUploadDeliveryNoticeView,
  scopedUploadState
} from '../attachments/uploads/native-chat-upload-refusal-copy'

const OWNER = {
  kind: 'runtime-session' as const,
  environmentId: 'env-1',
  pairingRevision: 1,
  sessionId: 'session-1'
}

describe('staged upload refusals and retry guards', () => {
  beforeEach(() => {
    clearStructuredAgentSessionPendingSends('session-1')
    setNativeChatStagedUploadState('/tmp/big.mov', undefined)
    setNativeChatStagedUploadState('/tmp/ok.png', undefined)
    setNativeChatStagedUploadState('/tmp/down.mov', undefined)
  })

  it('blocks manual retry for permanent refusals while allowing retry for transient failures', () => {
    const retried: string[] = []
    setNativeChatStagedUploadRetryHandler((_s, _o, p) => retried.push(p))

    const refusalErr = uploadResultFailureError(
      {
        uploaded: [],
        skipped: [],
        failed: [
          {
            sourcePath: '/tmp/big.mov',
            reason: "'big.mov' is 52 MB, over the 50 MB chat attachment limit",
            retryable: false,
            refusalKind: 'over-limit',
            byteLength: 52 * 1024 * 1024
          }
        ]
      },
      '/tmp/big.mov',
      OWNER.environmentId
    )
    expect(readStagedUploadRefusal(refusalErr)?.kind).toBe('over-limit')
    setNativeChatStagedUploadState(
      '/tmp/big.mov',
      failedState(refusalErr.message, 'scope-1', OWNER, refusalErr)
    )
    expect(getNativeChatStagedUploadState('/tmp/big.mov')).toMatchObject({
      status: 'failed',
      retryable: false,
      refusalKind: 'over-limit',
      byteLength: 52 * 1024 * 1024
    })

    setNativeChatStagedUploadState(
      '/tmp/down.mov',
      failedState("Can't reach demo-server", 'scope-1', OWNER)
    )

    retryNativeChatStagedUpload('/tmp/big.mov')
    retryNativeChatStagedUpload('/tmp/down.mov')
    expect(retried).toEqual(['/tmp/down.mov'])
  })

  it('rejects prepare immediately on a known permanent blocker and preserves successful siblings', async () => {
    const refusalErr = hostAnsweredUploadError('over limit', {
      kind: 'over-limit',
      byteLength: AGENT_SESSION_ATTACHMENT_MAX_BYTES + 1,
      sourcePath: '/tmp/big.mov',
      environmentId: OWNER.environmentId
    })
    setNativeChatStagedUploadState(
      '/tmp/big.mov',
      failedState(refusalErr.message, 'scope-1', OWNER, refusalErr)
    )
    const okPromise = Promise.resolve('/host/store/ok.png')
    const store: StagedUploadStore = {
      scope: 'scope-1',
      paths: new Set(['/tmp/ok.png', '/tmp/big.mov']),
      uploads: new Map([['k', new Map([['/tmp/ok.png', okPromise]])]]),
      activeRequests: new Map()
    }

    // Invoke prepareStagedInputUploads directly: hits findPermanentBlocker without restarting
    // uploads and leaves the already-uploaded sibling intact.
    const session = { sessionId: 'session-1', runtimeEnvironmentId: 'env-1' }
    const input = { text: 'check @/tmp/ok.png @/tmp/big.mov', attachments: [] }
    const paths = ['/tmp/ok.png', '/tmp/big.mov']
    await expect(prepareStagedInputUploads(() => store, input, paths, session)).rejects.toThrow(
      'over limit'
    )
    expect(store.uploads.get('k')?.get('/tmp/ok.png')).toBe(okPromise)

    // Verify queue retry guard and delivery notice omit Retry and offer Edit for refusals.
    const slot = takeStructuredAgentSessionSendSlot({
      sessionId: 'session-1',
      text: 'check @/tmp/big.mov',
      attachments: [],
      uploadState: 'uploading'
    })!
    let controls: ChainedSendControls = {}
    let attempts = 0
    enqueueChainedSend(
      {
        sessionId: 'session-1',
        text: 'check @/tmp/big.mov',
        attachments: [],
        target: { kind: 'environment', environmentId: 'env-1' },
        prepareAttachments: async () => {
          attempts += 1
          return prepareStagedInputUploads(() => store, input, paths, session)
        }
      },
      {
        clientMessageId: slot.clientMessageId,
        outcome: new Promise(() => {}),
        legacy: () => {},
        active: () => true,
        prepare: () => true,
        send: () => {}
      },
      (c) => {
        controls = c
      }
    )

    await vi.waitFor(() => {
      expect(
        findStructuredAgentSessionPendingSend('session-1', slot.clientMessageId)?.uploadState
      ).toBe('failed')
    })
    expect(attempts).toBe(1)
    const pending = findStructuredAgentSessionPendingSend('session-1', slot.clientMessageId)
    expect(pending?.uploadFailureReason).toMatchObject({
      retryable: false,
      kind: 'over-limit',
      byteLength: AGENT_SESSION_ATTACHMENT_MAX_BYTES + 1
    })

    // Queue retry is a no-op for permanent refusals.
    controls.retry?.()
    await Promise.resolve()
    expect(attempts).toBe(1)

    // Delivery notice offers Edit only (no Retry, no Dismiss) and sibling promise is untouched.
    const notices = structuredAgentSessionDeliveryNotices({
      pending: getStructuredAgentSessionPendingSends('session-1'),
      submissions: [],
      agentName: 'Codex',
      startFailures: []
    })
    const notice = [...notices.values()][0]
    expect(notice && 'text' in notice ? notice.text : '').toBe(
      'Not sent: big.mov is 50.1 MB, over the 50 MB limit. Edit to remove it or attach a smaller copy.'
    )
    expect(notice?.onEdit).toBeTypeOf('function')
    expect(notice?.onRetry).toBeUndefined()
    expect(notice?.onDismiss).toBeUndefined()
    expect(store.uploads.get('k')?.get('/tmp/ok.png')).toBe(okPromise)
  })

  it('preserves shared caller behavior and formats disconnect, stall, card meta and host-row suppression', () => {
    const onRetry = vi.fn()
    const onDismiss = vi.fn()
    // Shared caller (no uploadFailureReason) keeps "Upload failed" + Retry + Dismiss.
    const shared = nativeChatUploadDeliveryNotice({
      uploadState: 'failed',
      onRetry,
      onDismiss
    })
    expect(shared?.text).toBe('Upload failed')
    expect(shared?.onRetry).toBe(onRetry)
    expect(shared?.onDismiss).toBe(onDismiss)

    // Stall & disconnect delivery copy.
    expect(nativeChatUploadDeliveryNoticeView('stalled').text).toBe(
      'Upload stalled — check your connection and retry'
    )
    expect(
      nativeChatUploadDeliveryNoticeView(
        { reason: 'down', retryable: true, unreachable: true, environmentId: 'env-1' },
        undefined,
        () => 'demo-server'
      ).text
    ).toBe("Not sent: can't reach demo-server.")

    // Card meta facts without "Upload failed".
    expect(
      nativeChatUploadCardMeta('/tmp/demo.mov', {
        status: 'failed',
        reason: 'over',
        scope: 's',
        owner: OWNER,
        retryable: false,
        refusalKind: 'over-limit',
        byteLength: 212 * 1024 * 1024
      })
    ).toBe('MOV · 212 MB')
    expect(
      nativeChatUploadCardMeta('/tmp/demo.mov', {
        status: 'failed',
        reason: 'down',
        scope: 's',
        owner: OWNER,
        unreachable: true
      })
    ).toBe('MOV')

    // Host offline row suppresses waiting file notice, while keeping permanent refusal notice.
    const suppressed = buildComposerUploadNotices({
      entries: [
        {
          path: '/tmp/down.mov',
          state: { status: 'failed', reason: 'down', scope: 's', owner: OWNER, unreachable: true }
        }
      ],
      hostOfflineRowShown: true,
      onRemovePaths: () => {},
      hostLabel: () => 'demo-server'
    })
    expect(suppressed).toHaveLength(0)

    // Disconnect delivery notice offers Retry and Dismiss (no Edit).
    const disconnectNotice = nativeChatUploadDeliveryNotice({
      uploadState: 'failed',
      uploadFailureReason: {
        reason: "Can't reach demo-server.",
        retryable: true,
        unreachable: true,
        environmentId: 'env-1'
      },
      onRetry,
      onDismiss
    })
    expect(disconnectNotice?.onRetry).toBe(onRetry)
    expect(disconnectNotice?.onDismiss).toBe(onDismiss)
    expect(disconnectNotice?.onEdit).toBeUndefined()

    // Unreachable error preserves environmentId, and scopedUploadState isolates cross-chat failures.
    const unreachErr = unreachableUploadError("Can't reach demo-server", 'env-1')
    expect(unreachErr.message).toBe("Can't reach demo-server")
    const chatAFail = {
      status: 'failed' as const,
      reason: 'over limit',
      scope: 'chat-a',
      owner: OWNER,
      retryable: false as const
    }
    expect(scopedUploadState(chatAFail, { scope: 'chat-a' })).toBe(chatAFail)
    expect(scopedUploadState(chatAFail, { scope: 'chat-b' })).toBeUndefined()
    expect(scopedUploadState(chatAFail, { envId: OWNER.environmentId })).toBe(chatAFail)
    expect(scopedUploadState(chatAFail, { envId: null })).toBeUndefined()
    expect(scopedUploadState(chatAFail, { envId: 'env-other' })).toBeUndefined()
  })
})
