import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import {
  releaseNativeChatStagedFiles,
  stageNativeChatDraftFile,
  startNativeChatStagedUploads
} from './native-chat-draft-attachment-staging'
import { getNativeChatStagedUploadState } from './native-chat-staged-uploads'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { connectedRuntimeStatus } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import { toRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
// Evaluate the host-wait module (and the store it reads) at collection time, before the
// per-test window stub is installed; its lazy load inside uploads would hang on store init.
import './native-chat-staged-upload-host-wait'

// The contact watch, the revision registry and the runtime-status slice are production code
// here: only the upload transport and owner resolution (main's side of the boundary) are mocked.
const relayedId = toRelayedWslHostEnvironmentId({
  pairedEnvironmentId: 'q10',
  hostEnvironmentId: 'wsl:orca-qa'
})

const uploadMocks = vi.hoisted(() => ({
  prepare: vi.fn(),
  upload: vi.fn(),
  abort: vi.fn()
}))

vi.mock('../attachments/uploads/native-chat-session-attachment-upload', () => ({
  prepareNativeChatSessionAttachmentUpload: uploadMocks.prepare,
  uploadNativeChatSessionAttachmentPaths: uploadMocks.upload,
  abortNativeChatSessionAttachmentUpload: uploadMocks.abort
}))

const ownerState = vi.hoisted(() => ({ pairingRevision: 5 }))

const ownerMocks = vi.hoisted(() => ({
  resolve: vi.fn(),
  resolveScope: vi.fn(() => undefined as unknown)
}))

vi.mock('../attachments/uploads/native-chat-attachment-owner', () => ({
  resolveNativeChatRuntimeSessionAttachmentOwner: ownerMocks.resolve,
  resolveNativeChatStructuredDraftAttachmentOwner: ownerMocks.resolveScope
}))

describe('native-chat staged upload contact-regained retry', () => {
  const scope = 'structured:session-1'
  const owner = {
    kind: 'runtime-session' as const,
    sessionId: 'session-1',
    environmentId: relayedId,
    pairingRevision: 4
  }

  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState(), true)
    replaceRuntimeEnvironmentRevisions([{ id: 'q10', createdAt: 1, pairingRevision: 5 }], {
      retired: [],
      sameHost: [{ id: 'q10', fromRevision: 4, toRevision: 5 }]
    })
    ownerState.pairingRevision = 5
    ownerMocks.resolve.mockImplementation(
      (session: { sessionId: string; runtimeEnvironmentId: string }) =>
        ({
          kind: 'runtime-session',
          sessionId: session.sessionId,
          environmentId: session.runtimeEnvironmentId,
          pairingRevision: ownerState.pairingRevision
        }) as never
    )
    ownerMocks.resolveScope.mockReturnValue(undefined)
    uploadMocks.prepare.mockReset().mockImplementation(async (o: typeof owner) => ({
      ok: true as const,
      target: {
        environmentId: o.environmentId,
        sessionId: o.sessionId,
        expectedEnvironmentPairingRevision: o.pairingRevision,
        expectedEnvironmentRuntimeId: o.pairingRevision === 4 ? 'rt-a' : 'rt-b'
      }
    }))
    uploadMocks.upload.mockReset()
    uploadMocks.abort.mockReset()
    vi.stubGlobal('window', {
      api: {
        fs: {
          stat: vi.fn().mockResolvedValue({ isDirectory: false }),
          onAgentSessionAttachmentUploadProgress: () => () => {}
        }
      }
    })
  })

  afterEach(() => {
    releaseNativeChatStagedFiles(scope)
    replaceRuntimeEnvironmentRevisions([])
    useAppStore.setState(useAppStore.getInitialState(), true)
    vi.unstubAllGlobals()
  })

  it('retries once when a verified status publication wakes the real contact watch', async () => {
    // Unverified entry: the failed upload is classified as waiting for its host.
    useAppStore.getState().setRuntimeEnvironmentStatus(relayedId, { status: null, checkedAt: 1 })
    uploadMocks.upload.mockRejectedValueOnce(new Error('Link dropped'))
    stageNativeChatDraftFile(scope, '/tmp/contact.png')
    await startNativeChatStagedUploads(scope, owner, ['/tmp/contact.png'])
    await vi.waitFor(() =>
      expect(getNativeChatStagedUploadState('/tmp/contact.png')).toMatchObject({
        status: 'failed',
        unreachable: true
      })
    )
    const contactBefore = useAppStore
      .getState()
      .runtimeStatusByEnvironmentId.get(relayedId)?.hostContactEpoch
    expect(uploadMocks.upload).toHaveBeenCalledTimes(1)

    // No mocked listener is fired: the real slice publishes the verified status, advances the
    // contact epoch and the real evaluator wakes the watch.
    uploadMocks.upload.mockResolvedValueOnce({
      uploaded: [
        { sourcePath: '/tmp/contact.png', path: '/host/agent-session-attachments/u14/contact.png' }
      ],
      skipped: [],
      failed: []
    })
    useAppStore.getState().setRuntimeEnvironmentStatus(relayedId, connectedRuntimeStatus('rt-b', 0))
    expect(
      useAppStore.getState().runtimeStatusByEnvironmentId.get(relayedId)?.hostContactEpoch
    ).toBe((contactBefore ?? 0) + 1)
    await vi.waitFor(() =>
      expect(getNativeChatStagedUploadState('/tmp/contact.png')).toBeUndefined()
    )
    expect(uploadMocks.upload).toHaveBeenCalledTimes(2)
    expect(uploadMocks.upload.mock.calls[1]?.[0]).toEqual(['/tmp/contact.png'])
    expect(uploadMocks.upload.mock.calls[1]?.[1]).toMatchObject({
      environmentId: relayedId,
      sessionId: 'session-1',
      expectedEnvironmentPairingRevision: 5,
      expectedEnvironmentRuntimeId: 'rt-b'
    })
  })
})
