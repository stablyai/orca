import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  releaseNativeChatStagedFiles,
  stageNativeChatDraftFile,
  startNativeChatStagedUploads
} from './native-chat-draft-attachment-staging'
import {
  getNativeChatStagedUploadState,
  retryNativeChatStagedUpload
} from './native-chat-staged-uploads'
import {
  getRuntimeEnvironmentRegistration,
  replaceRuntimeEnvironmentRevisions
} from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import type { NativeChatRuntimeSessionAttachmentOwner } from '../attachments/uploads/native-chat-attachment-owner'
import {
  classifyPeerReplacements,
  replacedRuntimeEnvironmentIds
} from '@/store/slices/runtime-status/runtime-environment-peer-replacement'
// Evaluate the host-wait module (and the store it reads) at collection time, before the
// per-test window stub is installed; its lazy load inside uploads would hang on store init.
import './native-chat-staged-upload-host-wait'

const OWNER = {
  kind: 'runtime-session' as const,
  sessionId: 'session-1',
  environmentId: 'env-1',
  pairingRevision: 1
}

const TARGET = {
  environmentId: 'env-1',
  sessionId: 'session-1',
  expectedEnvironmentPairingRevision: 1,
  expectedEnvironmentRuntimeId: 'rt-1'
}

const uploadMocks = vi.hoisted(() => ({ prepare: vi.fn(), upload: vi.fn(), abort: vi.fn() }))

vi.mock('../attachments/uploads/native-chat-session-attachment-upload', () => ({
  prepareNativeChatSessionAttachmentUpload: uploadMocks.prepare,
  uploadNativeChatSessionAttachmentPaths: uploadMocks.upload,
  abortNativeChatSessionAttachmentUpload: uploadMocks.abort
}))

const currentOwnerState = vi.hoisted(() => ({ pairingRevision: 1, notReady: false }))

const ownerMocks = vi.hoisted(() => ({
  resolve: vi.fn(),
  resolveScope: vi.fn(() => undefined as unknown)
}))

vi.mock('../attachments/uploads/native-chat-attachment-owner', () => ({
  resolveNativeChatRuntimeSessionAttachmentOwner: ownerMocks.resolve,
  resolveNativeChatStructuredDraftAttachmentOwner: ownerMocks.resolveScope
}))

const host = vi.hoisted((): { state: string; regained: Map<string, Set<() => void>> } => ({
  state: 'connected',
  regained: new Map()
}))

vi.mock('@/runtime/hosts/connections/runtime-host-connection-state', () => ({
  runtimeHostConnectionStateForEntry: () => host.state
}))

vi.mock('@/runtime/hosts/display/execution-host-display-label', () => ({
  selectExecutionHostDisplayLabel: () => 'Remote Mac'
}))

vi.mock('@/runtime/hosts/connections/runtime-host-contact-regained', () => ({
  subscribeRuntimeHostContactRegained: (environmentId: string, listener: () => void) => {
    const listeners = host.regained.get(environmentId) ?? new Set()
    host.regained.set(environmentId, listeners)
    listeners.add(listener)
    return () => listeners.delete(listener)
  }
}))

describe('native-chat staged upload retry registration identity', () => {
  const scope = 'structured:session-1'

  beforeEach(() => {
    currentOwnerState.pairingRevision = 1
    currentOwnerState.notReady = false
    ownerMocks.resolve.mockReset().mockImplementation(
      (session: { sessionId: string; runtimeEnvironmentId: string }) =>
        (currentOwnerState.notReady
          ? { kind: 'not-ready' }
          : {
              kind: 'runtime-session',
              sessionId: session.sessionId,
              environmentId: session.runtimeEnvironmentId,
              pairingRevision: currentOwnerState.pairingRevision
            }) as never
    )
    ownerMocks.resolveScope.mockReset().mockReturnValue(undefined)
    replaceRuntimeEnvironmentRevisions([{ id: 'env-1', createdAt: 1, pairingRevision: 1 }])
    host.state = 'connected'
    uploadMocks.prepare.mockReset().mockResolvedValue({ ok: true, target: TARGET })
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
    releaseNativeChatStagedFiles('structured:session-2')
    replaceRuntimeEnvironmentRevisions([])
  })

  const failStagedUpload = async (
    path: string,
    owner: NativeChatRuntimeSessionAttachmentOwner = OWNER,
    message = 'Link dropped',
    uploadScope = scope
  ): Promise<void> => {
    uploadMocks.upload.mockRejectedValueOnce(new Error(message))
    stageNativeChatDraftFile(uploadScope, path)
    await startNativeChatStagedUploads(uploadScope, owner, [path])
    await vi.waitFor(() =>
      expect(getNativeChatStagedUploadState(path)).toMatchObject({ status: 'failed' })
    )
  }

  const prepareFromOwner =
    (runtimeId: (pairingRevision: number) => string) => async (owner: typeof OWNER) => ({
      ok: true as const,
      target: {
        environmentId: owner.environmentId,
        sessionId: owner.sessionId,
        expectedEnvironmentPairingRevision: owner.pairingRevision,
        expectedEnvironmentRuntimeId: runtimeId(owner.pairingRevision)
      }
    })

  const uploadedResult = (sourcePath: string, path: string) => ({
    uploaded: [{ sourcePath, path }],
    skipped: [],
    failed: []
  })

  const sshCatalogRow = (
    pairingRevision: number,
    localPort: number,
    hostKeyFingerprint?: string
  ) => ({
    id: 'env-ssh',
    createdAt: 1,
    pairingRevision,
    orcadDeployment: {
      sshTargetId: 'target-1',
      sshTargetGeneration: 1,
      localPort,
      remotePort: 6800
    },
    ...(hostKeyFingerprint ? { hostKeyFingerprint } : {})
  })

  const publishCatalog = (
    previous: ReturnType<typeof sshCatalogRow>[],
    next: ReturnType<typeof sshCatalogRow>[]
  ) => {
    const classified = classifyPeerReplacements(
      previous,
      next,
      replacedRuntimeEnvironmentIds(previous, next)
    )
    replaceRuntimeEnvironmentRevisions(next, classified)
    return classified
  }

  const sshOwner = (pairingRevision: number) => ({
    kind: 'runtime-session' as const,
    sessionId: 'session-1',
    environmentId: 'env-ssh',
    pairingRevision
  })

  it('retries a tokenless shared-host owner at revision 0 with no registration', async () => {
    uploadMocks.prepare.mockImplementation(prepareFromOwner((revision) => `rt-${revision}`))
    currentOwnerState.pairingRevision = 0
    await failStagedUpload('/tmp/shared.png', {
      ...sshOwner(0),
      environmentId: 'shared-host-x'
    })
    uploadMocks.upload.mockResolvedValueOnce(
      uploadedResult('/tmp/shared.png', '/host/agent-session-attachments/u30/shared.png')
    )
    retryNativeChatStagedUpload('/tmp/shared.png')
    await vi.waitFor(() =>
      expect(getNativeChatStagedUploadState('/tmp/shared.png')).toBeUndefined()
    )
    expect(uploadMocks.upload).toHaveBeenCalledTimes(2)
  })

  it('refuses an owner captured before retirement even after a later same-host rotation', async () => {
    uploadMocks.prepare.mockImplementation(prepareFromOwner((revision) => `rt-${revision}`))
    publishCatalog([sshCatalogRow(4, 57537, 'fp-1')], [sshCatalogRow(4, 57537, 'fp-1')])
    publishCatalog([sshCatalogRow(4, 57537, 'fp-1')], [sshCatalogRow(5, 61720)])
    const retiredRegistration = getRuntimeEnvironmentRegistration('env-ssh')
    currentOwnerState.pairingRevision = 5
    host.state = 'reconnecting'
    await failStagedUpload('/tmp/chain-old.png', {
      ...sshOwner(5),
      registration: retiredRegistration
    })
    await vi.waitFor(() =>
      expect(getNativeChatStagedUploadState('/tmp/chain-old.png')).toMatchObject({
        status: 'failed',
        unreachable: true
      })
    )
    // Revision 5 is retired as another machine, then that machine rotates 5 -> 6 proven.
    expect(
      publishCatalog([sshCatalogRow(5, 61720)], [sshCatalogRow(5, 61720, 'fp-2')]).retired
    ).toEqual(['env-ssh'])
    expect(
      publishCatalog([sshCatalogRow(5, 61720, 'fp-2')], [sshCatalogRow(6, 61720, 'fp-2')]).sameHost
    ).toEqual([{ id: 'env-ssh', fromRevision: 5, toRevision: 6 }])
    currentOwnerState.pairingRevision = 6
    uploadMocks.upload.mockResolvedValueOnce(
      uploadedResult('/tmp/chain-old.png', '/host/agent-session-attachments/u31/chain-old.png')
    )
    retryNativeChatStagedUpload('/tmp/chain-old.png')
    await new Promise((resolve) => setTimeout(resolve, 0))
    // The captured registration was retired: the 5 -> 6 chain belongs to the replacement.
    expect(uploadMocks.upload).toHaveBeenCalledTimes(1)
    expect(getNativeChatStagedUploadState('/tmp/chain-old.png')).toMatchObject({ status: 'failed' })

    // Drop the success queued above in case the refused retry had consumed it.
    uploadMocks.upload.mockReset()
    await failStagedUpload('/tmp/chain-new.png', {
      ...sshOwner(6),
      registration: getRuntimeEnvironmentRegistration('env-ssh')
    })
    uploadMocks.upload.mockResolvedValueOnce(
      uploadedResult('/tmp/chain-new.png', '/host/agent-session-attachments/u32/chain-new.png')
    )
    retryNativeChatStagedUpload('/tmp/chain-new.png')
    await vi.waitFor(() =>
      expect(getNativeChatStagedUploadState('/tmp/chain-new.png')).toBeUndefined()
    )
    expect(uploadMocks.upload).toHaveBeenCalledTimes(2)
  })

  it('retries once after an in-flight attempt settles when a regain arrived during it', async () => {
    host.state = 'reconnecting'
    await failStagedUpload('/tmp/pending-regain.png')
    await vi.waitFor(() =>
      expect(getNativeChatStagedUploadState('/tmp/pending-regain.png')).toMatchObject({
        status: 'failed',
        unreachable: true
      })
    )
    currentOwnerState.pairingRevision = 2
    replaceRuntimeEnvironmentRevisions([{ id: 'env-1', createdAt: 1, pairingRevision: 2 }], {
      retired: [],
      sameHost: [{ id: 'env-1', fromRevision: 1, toRevision: 2 }]
    })
    const prepareGate = Promise.withResolvers<{
      ok: true
      target: {
        environmentId: string
        sessionId: string
        expectedEnvironmentPairingRevision: number
        expectedEnvironmentRuntimeId: string
      }
    }>()
    uploadMocks.prepare.mockImplementationOnce(async () => prepareGate.promise)
    uploadMocks.prepare.mockImplementation(prepareFromOwner((revision) => `rt-${revision}`))
    uploadMocks.upload.mockRejectedValueOnce(new Error('Link dropped'))
    uploadMocks.upload.mockResolvedValueOnce(
      uploadedResult('/tmp/pending-regain.png', '/host/agent-session-attachments/u33/pending.png')
    )
    host.state = 'connected'
    retryNativeChatStagedUpload('/tmp/pending-regain.png')
    await new Promise((resolve) => setTimeout(resolve, 0))
    // A regain arrives while the first attempt is still preparing.
    host.regained.get('env-1')?.forEach((listener) => listener())
    prepareGate.resolve({
      ok: true,
      target: {
        environmentId: 'env-1',
        sessionId: 'session-1',
        expectedEnvironmentPairingRevision: 2,
        expectedEnvironmentRuntimeId: 'rt-2'
      }
    })
    await vi.waitFor(() =>
      expect(getNativeChatStagedUploadState('/tmp/pending-regain.png')).toBeUndefined()
    )
    expect(uploadMocks.upload).toHaveBeenCalledTimes(3)
  })
})
