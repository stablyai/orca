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
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { toRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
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

const currentOwnerState = vi.hoisted(() => ({
  pairingRevision: 1,
  notReady: false
}))

const ownerMocks = vi.hoisted(() => ({
  // Faithful to production: echoes the requested identity, stamps the registry's revision.
  resolve: vi.fn(
    (session: { sessionId: string; runtimeEnvironmentId: string }) =>
      ({
        kind: 'runtime-session',
        sessionId: session.sessionId,
        environmentId: session.runtimeEnvironmentId,
        pairingRevision: 1
      }) as const
  ),
  resolveScope: vi.fn(() => undefined as unknown)
}))

vi.mock('../attachments/uploads/native-chat-attachment-owner', () => ({
  resolveNativeChatRuntimeSessionAttachmentOwner: ownerMocks.resolve,
  resolveNativeChatStructuredDraftAttachmentOwner: ownerMocks.resolveScope
}))

const publishedSub = vi.hoisted(() => ({ subscribes: 0, unsubscribes: 0 }))

// Wrap the real registry: every other export stays production code, only the published
// subscription lifecycle is counted.
vi.mock(
  '@/runtime/rpc/environment-revisions/runtime-environment-revision',
  async (importOriginal) => {
    const actual = (await importOriginal()) as {
      onRuntimeEnvironmentRevisionsPublished: (listener: () => void) => () => void
      [key: string]: unknown
    }
    return {
      ...actual,
      onRuntimeEnvironmentRevisionsPublished: (listener: () => void) => {
        publishedSub.subscribes += 1
        const stop = actual.onRuntimeEnvironmentRevisionsPublished(listener)
        return () => {
          publishedSub.unsubscribes += 1
          stop()
        }
      }
    }
  }
)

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

describe('native-chat staged upload retry continuity', () => {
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
    publishedSub.subscribes = 0
    publishedSub.unsubscribes = 0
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
    owner = OWNER,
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

  it('auto-retries a relayed upload when paired continuity is proven without a new WSL contact event', async () => {
    const relayedId = toRelayedWslHostEnvironmentId({
      pairedEnvironmentId: 'q10',
      hostEnvironmentId: 'wsl:orca-qa'
    })
    const relayedOwner = {
      kind: 'runtime-session' as const,
      sessionId: 'session-1',
      environmentId: relayedId,
      pairingRevision: 4
    }
    uploadMocks.prepare.mockImplementation(
      prepareFromOwner((revision) => (revision === 4 ? 'rt-a' : 'rt-b'))
    )
    host.state = 'reconnecting'
    await failStagedUpload(
      '/tmp/relayed-auto.png',
      relayedOwner,
      'Could not connect to the remote Orca runtime'
    )
    await vi.waitFor(() =>
      expect(getNativeChatStagedUploadState('/tmp/relayed-auto.png')).toMatchObject({
        status: 'failed',
        unreachable: true
      })
    )
    // The paired machine rotates to revision 5 but continuity is still pending: the WSL host
    // being ready must not dispatch onto the unproven revision.
    currentOwnerState.pairingRevision = 5
    replaceRuntimeEnvironmentRevisions([{ id: 'q10', createdAt: 1, pairingRevision: 5 }], {
      retired: [],
      sameHost: [],
      pending: [{ id: 'q10', fromRevision: 4 }]
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(uploadMocks.upload).toHaveBeenCalledTimes(1)
    host.state = 'connected'
    host.regained.get(relayedId)?.forEach((listener) => listener())
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(uploadMocks.upload).toHaveBeenCalledTimes(1)
    expect(getNativeChatStagedUploadState('/tmp/relayed-auto.png')).toMatchObject({
      status: 'failed'
    })

    // Proof lands with no WSL contact transition: the continuity watch alone dispatches once.
    uploadMocks.upload.mockResolvedValueOnce(
      uploadedResult('/tmp/relayed-auto.png', '/host/agent-session-attachments/u6/relayed-auto.png')
    )
    replaceRuntimeEnvironmentRevisions([{ id: 'q10', createdAt: 1, pairingRevision: 5 }], {
      retired: [],
      sameHost: [{ id: 'q10', fromRevision: 4, toRevision: 5 }]
    })
    await vi.waitFor(() =>
      expect(getNativeChatStagedUploadState('/tmp/relayed-auto.png')).toBeUndefined()
    )
    expect(uploadMocks.upload).toHaveBeenCalledTimes(2)
    expect(uploadMocks.prepare.mock.calls[1]?.[0]).toMatchObject({
      environmentId: relayedId,
      pairingRevision: 5
    })
    expect(uploadMocks.upload.mock.calls[1]?.[1]).toMatchObject({
      environmentId: relayedId,
      sessionId: 'session-1',
      expectedEnvironmentPairingRevision: 5,
      expectedEnvironmentRuntimeId: 'rt-b'
    })

    // The watch is pruned after success, and an unchanged stamp never re-dispatches.
    const resolves = ownerMocks.resolve.mock.calls.length
    replaceRuntimeEnvironmentRevisions([{ id: 'q10', createdAt: 1, pairingRevision: 5 }], {
      retired: [],
      sameHost: [{ id: 'q10', fromRevision: 4, toRevision: 5 }]
    })
    replaceRuntimeEnvironmentRevisions([{ id: 'q10', createdAt: 1, pairingRevision: 6 }], {
      retired: [],
      sameHost: [{ id: 'q10', fromRevision: 5, toRevision: 6 }]
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(ownerMocks.resolve.mock.calls.length).toBe(resolves)
    expect(uploadMocks.upload).toHaveBeenCalledTimes(2)
  })

  // The classifier tests drive the production catalog classifier that decides sameHost /
  // pending / retired, instead of hand-constructing continuity records. The main-process store
  // write and IPC catalog broadcast upstream of it are not exercised in this unit environment.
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

  it('follows classifier-proven same-host continuity when an SSH tunnel port changes', async () => {
    uploadMocks.prepare.mockImplementation(
      prepareFromOwner((revision) => (revision === 1 ? 'rt-a' : 'rt-b'))
    )
    await failStagedUpload(
      '/tmp/ssh.png',
      sshOwner(1),
      'Could not connect to the remote Orca runtime'
    )
    uploadMocks.upload.mockResolvedValueOnce(
      uploadedResult('/tmp/ssh.png', '/host/agent-session-attachments/u7/ssh.png')
    )

    currentOwnerState.pairingRevision = 2
    const classified = publishCatalog(
      [sshCatalogRow(1, 57537, 'fp-1')],
      [sshCatalogRow(2, 61720, 'fp-1')]
    )
    expect(classified).toEqual({
      retired: [],
      sameHost: [{ id: 'env-ssh', fromRevision: 1, toRevision: 2 }],
      pending: []
    })

    retryNativeChatStagedUpload('/tmp/ssh.png')
    await vi.waitFor(() => expect(getNativeChatStagedUploadState('/tmp/ssh.png')).toBeUndefined())
    expect(uploadMocks.upload.mock.calls[1]?.[1]).toMatchObject({
      environmentId: 'env-ssh',
      sessionId: 'session-1',
      expectedEnvironmentPairingRevision: 2,
      expectedEnvironmentRuntimeId: 'rt-b'
    })
  })

  it('refuses a retry when the SSH classifier retires a fingerprint-mismatched replacement', async () => {
    await failStagedUpload('/tmp/ssh-replaced.png', sshOwner(1))

    currentOwnerState.pairingRevision = 2
    const classified = publishCatalog(
      [sshCatalogRow(1, 57537, 'fp-1')],
      [sshCatalogRow(2, 61720, 'fp-2')]
    )
    expect(classified.retired).toEqual(['env-ssh'])
    expect(classified.sameHost).toEqual([])

    retryNativeChatStagedUpload('/tmp/ssh-replaced.png')
    await vi.waitFor(() => expect(ownerMocks.resolve).toHaveBeenCalled())
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(uploadMocks.upload).toHaveBeenCalledTimes(1)
    expect(getNativeChatStagedUploadState('/tmp/ssh-replaced.png')).toMatchObject({
      status: 'failed'
    })
  })

  it('refuses while SSH continuity is deferred, then follows it once the fingerprint is proven', async () => {
    uploadMocks.prepare.mockImplementation(
      prepareFromOwner((revision) => (revision === 1 ? 'rt-a' : 'rt-b'))
    )
    await failStagedUpload('/tmp/ssh-deferred.png', sshOwner(1))
    uploadMocks.upload.mockResolvedValueOnce(
      uploadedResult('/tmp/ssh-deferred.png', '/host/agent-session-attachments/u8/ssh-deferred.png')
    )

    // Revision 2 arrives without a fingerprint: continuity is pending, retry must refuse.
    currentOwnerState.pairingRevision = 2
    const pending = publishCatalog([sshCatalogRow(1, 57537, 'fp-1')], [sshCatalogRow(2, 61720)])
    expect(pending.sameHost).toEqual([])
    expect(pending.pending).toEqual([{ id: 'env-ssh', fromRevision: 1 }])
    retryNativeChatStagedUpload('/tmp/ssh-deferred.png')
    await vi.waitFor(() => expect(ownerMocks.resolve).toHaveBeenCalled())
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(uploadMocks.upload).toHaveBeenCalledTimes(1)

    // A later catalog publish at the same revision carries the fingerprint: proven same host.
    const proven = publishCatalog([sshCatalogRow(2, 61720)], [sshCatalogRow(2, 61720, 'fp-1')])
    expect(proven.sameHost).toEqual([{ id: 'env-ssh', fromRevision: 1, toRevision: 2 }])
    retryNativeChatStagedUpload('/tmp/ssh-deferred.png')
    await vi.waitFor(() =>
      expect(getNativeChatStagedUploadState('/tmp/ssh-deferred.png')).toBeUndefined()
    )
    expect(uploadMocks.upload.mock.calls[1]?.[1]).toMatchObject({
      environmentId: 'env-ssh',
      expectedEnvironmentPairingRevision: 2,
      expectedEnvironmentRuntimeId: 'rt-b'
    })
  })

  it('shares one continuity subscription across relayed environments on the same paired machine', async () => {
    const relayedIdA = toRelayedWslHostEnvironmentId({
      pairedEnvironmentId: 'q10',
      hostEnvironmentId: 'wsl:a'
    })
    const relayedIdB = toRelayedWslHostEnvironmentId({
      pairedEnvironmentId: 'q10',
      hostEnvironmentId: 'wsl:b'
    })
    const ownerA = {
      kind: 'runtime-session' as const,
      sessionId: 'session-1',
      environmentId: relayedIdA,
      pairingRevision: 4
    }
    const ownerB = {
      kind: 'runtime-session' as const,
      sessionId: 'session-2',
      environmentId: relayedIdB,
      pairingRevision: 4
    }
    const scopeA = 'structured:session-1'
    const scopeB = 'structured:session-2'
    uploadMocks.prepare.mockImplementation(
      prepareFromOwner((revision) => (revision === 4 ? 'rt-a' : 'rt-b'))
    )
    host.state = 'reconnecting'
    await failStagedUpload('/tmp/multi-a.png', ownerA, 'Link dropped', scopeA)
    await failStagedUpload('/tmp/multi-b.png', ownerB, 'Link dropped', scopeB)
    await vi.waitFor(() =>
      expect(getNativeChatStagedUploadState('/tmp/multi-b.png')).toMatchObject({
        status: 'failed',
        unreachable: true
      })
    )
    // Both relayed environments wait behind exactly one live subscription for the paired machine.
    expect(publishedSub.subscribes - publishedSub.unsubscribes).toBe(1)

    // Pending continuity dispatches neither environment onto the unproven revision.
    currentOwnerState.pairingRevision = 5
    replaceRuntimeEnvironmentRevisions([{ id: 'q10', createdAt: 1, pairingRevision: 5 }], {
      retired: [],
      sameHost: [],
      pending: [{ id: 'q10', fromRevision: 4 }]
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(uploadMocks.upload).toHaveBeenCalledTimes(2)

    // Releasing environment A must not unsubscribe the shared watcher while B still waits:
    // exactly one live subscription remains (refused attempts may churn it, never duplicate it).
    releaseNativeChatStagedFiles(scopeA)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(publishedSub.subscribes - publishedSub.unsubscribes).toBe(1)

    // Proven continuity retries only the remaining environment, under its own identity.
    uploadMocks.upload.mockResolvedValueOnce(
      uploadedResult('/tmp/multi-b.png', '/host/agent-session-attachments/u9/multi-b.png')
    )
    replaceRuntimeEnvironmentRevisions([{ id: 'q10', createdAt: 1, pairingRevision: 5 }], {
      retired: [],
      sameHost: [{ id: 'q10', fromRevision: 4, toRevision: 5 }]
    })
    await vi.waitFor(() =>
      expect(getNativeChatStagedUploadState('/tmp/multi-b.png')).toBeUndefined()
    )
    expect(uploadMocks.upload).toHaveBeenCalledTimes(3)
    expect(uploadMocks.upload.mock.calls[2]?.[0]).toEqual(['/tmp/multi-b.png'])
    expect(uploadMocks.upload.mock.calls[2]?.[1]).toMatchObject({
      environmentId: relayedIdB,
      sessionId: 'session-2',
      expectedEnvironmentPairingRevision: 5,
      expectedEnvironmentRuntimeId: 'rt-b'
    })
    expect(getNativeChatStagedUploadState('/tmp/multi-a.png')).toBeUndefined()
    // Last waiting environment succeeded: no live subscription remains.
    expect(publishedSub.subscribes - publishedSub.unsubscribes).toBe(0)
    releaseNativeChatStagedFiles(scopeB)
  })

  it('unsubscribes the continuity watcher when the last waiting upload succeeds or is released', async () => {
    const relayedId = toRelayedWslHostEnvironmentId({
      pairedEnvironmentId: 'q10',
      hostEnvironmentId: 'wsl:orca-qa'
    })
    const relayedOwner = {
      kind: 'runtime-session' as const,
      sessionId: 'session-1',
      environmentId: relayedId,
      pairingRevision: 4
    }
    uploadMocks.prepare.mockImplementation(
      prepareFromOwner((revision) => (revision === 4 ? 'rt-a' : 'rt-b'))
    )
    host.state = 'reconnecting'
    await failStagedUpload('/tmp/cleanup-a.png', relayedOwner)
    await vi.waitFor(() =>
      expect(getNativeChatStagedUploadState('/tmp/cleanup-a.png')).toMatchObject({
        status: 'failed',
        unreachable: true
      })
    )
    expect(publishedSub.subscribes).toBe(1)
    expect(publishedSub.unsubscribes).toBe(0)

    // Success path: proving continuity retries, then the last waiting state disappears.
    uploadMocks.upload.mockResolvedValueOnce(
      uploadedResult('/tmp/cleanup-a.png', '/host/agent-session-attachments/u10/cleanup-a.png')
    )
    currentOwnerState.pairingRevision = 5
    replaceRuntimeEnvironmentRevisions([{ id: 'q10', createdAt: 1, pairingRevision: 5 }], {
      retired: [],
      sameHost: [{ id: 'q10', fromRevision: 4, toRevision: 5 }]
    })
    await vi.waitFor(() =>
      expect(getNativeChatStagedUploadState('/tmp/cleanup-a.png')).toBeUndefined()
    )
    expect(publishedSub.unsubscribes).toBe(1)

    // Release path: a new waiting failure re-subscribes; releasing it unsubscribes again.
    host.state = 'reconnecting'
    await failStagedUpload('/tmp/cleanup-b.png', { ...relayedOwner, pairingRevision: 5 })
    await vi.waitFor(() =>
      expect(getNativeChatStagedUploadState('/tmp/cleanup-b.png')).toMatchObject({
        status: 'failed',
        unreachable: true
      })
    )
    expect(publishedSub.subscribes).toBe(2)
    expect(publishedSub.unsubscribes).toBe(1)
    releaseNativeChatStagedFiles(scope)
    expect(getNativeChatStagedUploadState('/tmp/cleanup-b.png')).toBeUndefined()
    expect(publishedSub.unsubscribes).toBe(2)
  })

  it('retries when the failure lands after continuity proof and contact later recovers', async () => {
    const relayedId = toRelayedWslHostEnvironmentId({
      pairedEnvironmentId: 'q10',
      hostEnvironmentId: 'wsl:orca-qa'
    })
    const relayedOwner = {
      kind: 'runtime-session' as const,
      sessionId: 'session-1',
      environmentId: relayedId,
      pairingRevision: 4
    }
    uploadMocks.prepare.mockImplementation(
      prepareFromOwner((revision) => (revision === 4 ? 'rt-a' : 'rt-b'))
    )
    // Continuity for 4 -> 5 is proven before the upload's failure is ever recorded, so the
    // continuity watcher can only baseline on the already-current stamp: no second
    // publication will ever arrive to wake it.
    currentOwnerState.pairingRevision = 5
    replaceRuntimeEnvironmentRevisions([{ id: 'q10', createdAt: 1, pairingRevision: 5 }], {
      retired: [],
      sameHost: [{ id: 'q10', fromRevision: 4, toRevision: 5 }]
    })
    host.state = 'reconnecting'
    await failStagedUpload('/tmp/late-proof.png', relayedOwner)
    await vi.waitFor(() =>
      expect(getNativeChatStagedUploadState('/tmp/late-proof.png')).toMatchObject({
        status: 'failed',
        unreachable: true
      })
    )
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(uploadMocks.upload).toHaveBeenCalledTimes(1)

    // The outage clearing is itself a contact transition (verified status advances the contact
    // marks), so the existing contact watch dispatches with continuity already proven.
    uploadMocks.upload.mockResolvedValueOnce(
      uploadedResult('/tmp/late-proof.png', '/host/agent-session-attachments/u11/late-proof.png')
    )
    host.state = 'connected'
    host.regained.get(relayedId)?.forEach((listener) => listener())
    await vi.waitFor(() =>
      expect(getNativeChatStagedUploadState('/tmp/late-proof.png')).toBeUndefined()
    )
    expect(uploadMocks.upload).toHaveBeenCalledTimes(2)
    expect(uploadMocks.upload.mock.calls[1]?.[1]).toMatchObject({
      environmentId: relayedId,
      sessionId: 'session-1',
      expectedEnvironmentPairingRevision: 5,
      expectedEnvironmentRuntimeId: 'rt-b'
    })
  })
})
