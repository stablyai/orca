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
import { getRuntimeEnvironmentRegistration } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import type { NativeChatRuntimeSessionAttachmentOwner } from '../attachments/uploads/native-chat-attachment-owner'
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

const RELAYED_ID = toRelayedWslHostEnvironmentId({
  pairedEnvironmentId: 'q10',
  hostEnvironmentId: 'wsl:orca-qa'
})

const RELAYED_OWNER = {
  kind: 'runtime-session' as const,
  sessionId: 'session-1',
  environmentId: RELAYED_ID,
  pairingRevision: 4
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

// A one-shot publication queued from inside the continuity gate, so it lands after the gate's
// decision but before the refusal's rearm, like a publication continuation already in flight.
const continuityGate = vi.hoisted(() => ({ after: null as null | (() => void) }))

// Wrap the real registry: every other export stays production code, only the published
// subscription lifecycle is counted.
vi.mock(
  '@/runtime/rpc/environment-revisions/runtime-environment-revision',
  async (importOriginal) => {
    const actual = (await importOriginal()) as {
      onRuntimeEnvironmentRevisionsPublished: (listener: () => void) => () => void
      resolveContinuedRuntimeEnvironmentRevision: (
        environmentId: string,
        revision: number | undefined
      ) => number | undefined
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
      },
      resolveContinuedRuntimeEnvironmentRevision: (
        environmentId: string,
        revision: number | undefined
      ) => {
        const resolved = actual.resolveContinuedRuntimeEnvironmentRevision(environmentId, revision)
        const after = continuityGate.after
        if (after) {
          continuityGate.after = null
          queueMicrotask(after)
        }
        return resolved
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

  it('auto-retries a relayed upload when paired continuity is proven without a new WSL contact event', async () => {
    const relayedId = RELAYED_ID
    const relayedOwner = RELAYED_OWNER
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
    const relayedOwner = RELAYED_OWNER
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

  it('retries when continuity is proven between a refused attempt and its rearm', async () => {
    const relayedId = RELAYED_ID
    const relayedOwner = RELAYED_OWNER
    uploadMocks.prepare.mockImplementation(
      prepareFromOwner((revision) => (revision === 4 ? 'rt-a' : 'rt-b'))
    )
    host.state = 'reconnecting'
    await failStagedUpload('/tmp/rearm-race.png', relayedOwner)
    await vi.waitFor(() =>
      expect(getNativeChatStagedUploadState('/tmp/rearm-race.png')).toMatchObject({
        status: 'failed',
        unreachable: true
      })
    )
    // The attempt's gate reads continuity while it is still pending, and proven continuity is
    // published before the refusal's rearm can recreate the watches.
    continuityGate.after = () =>
      replaceRuntimeEnvironmentRevisions([{ id: 'q10', createdAt: 1, pairingRevision: 5 }], {
        retired: [],
        sameHost: [{ id: 'q10', fromRevision: 4, toRevision: 5 }]
      })
    currentOwnerState.pairingRevision = 5
    replaceRuntimeEnvironmentRevisions([{ id: 'q10', createdAt: 1, pairingRevision: 5 }], {
      retired: [],
      sameHost: [],
      pending: [{ id: 'q10', fromRevision: 4 }]
    })
    uploadMocks.upload.mockResolvedValueOnce(
      uploadedResult('/tmp/rearm-race.png', '/host/agent-session-attachments/u12/rearm-race.png')
    )
    await vi.waitFor(() =>
      expect(getNativeChatStagedUploadState('/tmp/rearm-race.png')).toBeUndefined()
    )
    expect(uploadMocks.upload).toHaveBeenCalledTimes(2)
    expect(uploadMocks.upload.mock.calls[1]?.[1]).toMatchObject({
      environmentId: relayedId,
      sessionId: 'session-1',
      expectedEnvironmentPairingRevision: 5,
      expectedEnvironmentRuntimeId: 'rt-b'
    })
  })

  it('does not retry when the stamp moves but continuity is still unproven', async () => {
    const relayedOwner = RELAYED_OWNER
    uploadMocks.prepare.mockImplementation(
      prepareFromOwner((revision) => (revision === 4 ? 'rt-a' : 'rt-b'))
    )
    host.state = 'reconnecting'
    await failStagedUpload('/tmp/rearm-pending.png', relayedOwner)
    await vi.waitFor(() =>
      expect(getNativeChatStagedUploadState('/tmp/rearm-pending.png')).toMatchObject({
        status: 'failed',
        unreachable: true
      })
    )
    continuityGate.after = () => {
      currentOwnerState.pairingRevision = 6
      replaceRuntimeEnvironmentRevisions([{ id: 'q10', createdAt: 1, pairingRevision: 6 }], {
        retired: [],
        sameHost: [],
        pending: [{ id: 'q10', fromRevision: 4 }]
      })
    }
    currentOwnerState.pairingRevision = 5
    replaceRuntimeEnvironmentRevisions([{ id: 'q10', createdAt: 1, pairingRevision: 5 }], {
      retired: [],
      sameHost: [],
      pending: [{ id: 'q10', fromRevision: 4 }]
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    // The stamp moved during the refused attempt, but continuity is unproven: no retry.
    expect(uploadMocks.upload).toHaveBeenCalledTimes(1)
    expect(getNativeChatStagedUploadState('/tmp/rearm-pending.png')).toMatchObject({
      status: 'failed'
    })

    // A later proof dispatches through the rearmed watch once continuity is decided.
    uploadMocks.upload.mockResolvedValueOnce(
      uploadedResult(
        '/tmp/rearm-pending.png',
        '/host/agent-session-attachments/u13/rearm-pending.png'
      )
    )
    replaceRuntimeEnvironmentRevisions([{ id: 'q10', createdAt: 1, pairingRevision: 6 }], {
      retired: [],
      sameHost: [{ id: 'q10', fromRevision: 4, toRevision: 6 }]
    })
    await vi.waitFor(() =>
      expect(getNativeChatStagedUploadState('/tmp/rearm-pending.png')).toBeUndefined()
    )
    expect(uploadMocks.upload).toHaveBeenCalledTimes(2)
  })

  it('keeps one retry in flight per path when continuity is proven again mid-attempt', async () => {
    const relayedId = RELAYED_ID
    const relayedOwner = RELAYED_OWNER
    uploadMocks.prepare.mockImplementation(
      prepareFromOwner((revision) => (revision === 4 ? 'rt-a' : revision === 5 ? 'rt-b' : 'rt-c'))
    )
    host.state = 'reconnecting'
    await failStagedUpload('/tmp/single-flight.png', relayedOwner)
    await vi.waitFor(() =>
      expect(getNativeChatStagedUploadState('/tmp/single-flight.png')).toMatchObject({
        status: 'failed',
        unreachable: true
      })
    )

    // A refused attempt reconciles into a second one; while that attempt resolves its owner,
    // 5 -> 6 is proven and the continuity watch asks for another retry.
    continuityGate.after = () =>
      replaceRuntimeEnvironmentRevisions([{ id: 'q10', createdAt: 1, pairingRevision: 5 }], {
        retired: [],
        sameHost: [{ id: 'q10', fromRevision: 4, toRevision: 5 }]
      })
    currentOwnerState.pairingRevision = 5
    replaceRuntimeEnvironmentRevisions([{ id: 'q10', createdAt: 1, pairingRevision: 5 }], {
      retired: [],
      sameHost: [],
      pending: [{ id: 'q10', fromRevision: 4 }]
    })
    let ownerResolves = 0
    ownerMocks.resolve.mockImplementation(
      (session: { sessionId: string; runtimeEnvironmentId: string }) => {
        ownerResolves += 1
        // The second attempt is the reconciled one: prove 5 -> 6 from inside its resolution.
        if (ownerResolves === 2) {
          replaceRuntimeEnvironmentRevisions([{ id: 'q10', createdAt: 1, pairingRevision: 6 }], {
            retired: [],
            sameHost: [{ id: 'q10', fromRevision: 5, toRevision: 6 }]
          })
          currentOwnerState.pairingRevision = 6
        }
        return {
          kind: 'runtime-session',
          sessionId: session.sessionId,
          environmentId: session.runtimeEnvironmentId,
          pairingRevision: currentOwnerState.pairingRevision
        } as never
      }
    )
    uploadMocks.upload.mockResolvedValueOnce(
      uploadedResult(
        '/tmp/single-flight.png',
        '/host/agent-session-attachments/u15/single-flight.png'
      )
    )
    await vi.waitFor(() =>
      expect(getNativeChatStagedUploadState('/tmp/single-flight.png')).toBeUndefined()
    )
    // Without the guard the nested request starts a second handler: prepare runs three times
    // (initial failure plus two concurrent attempts) instead of two.
    expect(uploadMocks.prepare).toHaveBeenCalledTimes(2)
    expect(uploadMocks.upload).toHaveBeenCalledTimes(2)
    expect(uploadMocks.upload.mock.calls[1]?.[1]).toMatchObject({
      environmentId: relayedId,
      sessionId: 'session-1',
      expectedEnvironmentPairingRevision: 6,
      expectedEnvironmentRuntimeId: 'rt-c'
    })
  })

  it('refuses a retry whose captured revision was retired under the same number', async () => {
    uploadMocks.prepare.mockImplementation(prepareFromOwner((revision) => `rt-${revision}`))
    // A managed host re-pairs at revision 5 without a host key, then the key arrives and
    // mismatches: revision 5 now names another machine.
    publishCatalog([sshCatalogRow(4, 57537, 'fp-1')], [sshCatalogRow(4, 57537, 'fp-1')])
    publishCatalog([sshCatalogRow(4, 57537, 'fp-1')], [sshCatalogRow(5, 61720)])
    currentOwnerState.pairingRevision = 5
    host.state = 'reconnecting'
    await failStagedUpload('/tmp/ssh-same-revision.png', sshOwner(5))
    await vi.waitFor(() =>
      expect(getNativeChatStagedUploadState('/tmp/ssh-same-revision.png')).toMatchObject({
        status: 'failed',
        unreachable: true
      })
    )
    const classified = publishCatalog([sshCatalogRow(5, 61720)], [sshCatalogRow(5, 61720, 'fp-2')])
    expect(classified.retired).toEqual(['env-ssh'])
    expect(classified.sameHost).toEqual([])
    uploadMocks.upload.mockResolvedValueOnce(
      uploadedResult(
        '/tmp/ssh-same-revision.png',
        '/host/agent-session-attachments/u16/ssh-same-revision.png'
      )
    )
    retryNativeChatStagedUpload('/tmp/ssh-same-revision.png')
    await new Promise((resolve) => setTimeout(resolve, 0))
    // The number matches the current registration, but it was retired as another machine.
    expect(uploadMocks.upload).toHaveBeenCalledTimes(1)
    expect(getNativeChatStagedUploadState('/tmp/ssh-same-revision.png')).toMatchObject({
      status: 'failed'
    })
  })

  it('recovers once at the newest proven revision when a dispatched upload fails', async () => {
    const relayedOwner = RELAYED_OWNER
    uploadMocks.prepare.mockImplementation(
      prepareFromOwner((revision) => (revision === 4 ? 'rt-a' : revision === 5 ? 'rt-b' : 'rt-c'))
    )
    host.state = 'reconnecting'
    await failStagedUpload('/tmp/dispatched-fail.png', relayedOwner)
    await vi.waitFor(() =>
      expect(getNativeChatStagedUploadState('/tmp/dispatched-fail.png')).toMatchObject({
        status: 'failed',
        unreachable: true
      })
    )
    // The refused attempt at pending 5 reconciles into A2 once 4 -> 5 is proven.
    continuityGate.after = () =>
      replaceRuntimeEnvironmentRevisions([{ id: 'q10', createdAt: 1, pairingRevision: 5 }], {
        retired: [],
        sameHost: [{ id: 'q10', fromRevision: 4, toRevision: 5 }]
      })
    currentOwnerState.pairingRevision = 5
    replaceRuntimeEnvironmentRevisions([{ id: 'q10', createdAt: 1, pairingRevision: 5 }], {
      retired: [],
      sameHost: [],
      pending: [{ id: 'q10', fromRevision: 4 }]
    })
    const transfer = Promise.withResolvers<{
      uploaded: { sourcePath: string; path: string }[]
      skipped: never[]
      failed: never[]
    }>()
    uploadMocks.upload.mockReturnValueOnce(transfer.promise)
    await vi.waitFor(() => expect(uploadMocks.upload).toHaveBeenCalledTimes(2))

    // 5 -> 6 is proven while A2's transfer is still pending, and then that transfer fails.
    currentOwnerState.pairingRevision = 6
    replaceRuntimeEnvironmentRevisions([{ id: 'q10', createdAt: 1, pairingRevision: 6 }], {
      retired: [],
      sameHost: [{ id: 'q10', fromRevision: 5, toRevision: 6 }]
    })
    uploadMocks.upload.mockResolvedValueOnce(
      uploadedResult('/tmp/dispatched-fail.png', '/host/agent-session-attachments/u17/fixed.png')
    )
    transfer.reject(new Error('Link dropped'))
    await vi.waitFor(() =>
      expect(getNativeChatStagedUploadState('/tmp/dispatched-fail.png')).toBeUndefined()
    )
    expect(uploadMocks.upload).toHaveBeenCalledTimes(3)
    expect(uploadMocks.upload.mock.calls[2]?.[1]).toMatchObject({
      expectedEnvironmentPairingRevision: 6,
      expectedEnvironmentRuntimeId: 'rt-c'
    })
  })

  it('does not auto-retry an upload failure without a continuity change', async () => {
    const relayedOwner = RELAYED_OWNER
    uploadMocks.prepare.mockImplementation(
      prepareFromOwner((revision) => (revision === 4 ? 'rt-a' : revision === 5 ? 'rt-b' : 'rt-c'))
    )
    host.state = 'reconnecting'
    await failStagedUpload('/tmp/plain-fail.png', relayedOwner)
    await vi.waitFor(() =>
      expect(getNativeChatStagedUploadState('/tmp/plain-fail.png')).toMatchObject({
        status: 'failed',
        unreachable: true
      })
    )
    continuityGate.after = () =>
      replaceRuntimeEnvironmentRevisions([{ id: 'q10', createdAt: 1, pairingRevision: 5 }], {
        retired: [],
        sameHost: [{ id: 'q10', fromRevision: 4, toRevision: 5 }]
      })
    currentOwnerState.pairingRevision = 5
    replaceRuntimeEnvironmentRevisions([{ id: 'q10', createdAt: 1, pairingRevision: 5 }], {
      retired: [],
      sameHost: [],
      pending: [{ id: 'q10', fromRevision: 4 }]
    })
    const transfer = Promise.withResolvers<{
      uploaded: { sourcePath: string; path: string }[]
      skipped: never[]
      failed: never[]
    }>()
    uploadMocks.upload.mockReturnValueOnce(transfer.promise)
    await vi.waitFor(() => expect(uploadMocks.upload).toHaveBeenCalledTimes(2))

    // No continuity publication during the transfer: its failure must not retry by itself.
    transfer.reject(new Error('Link dropped'))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(uploadMocks.upload).toHaveBeenCalledTimes(2)
    expect(getNativeChatStagedUploadState('/tmp/plain-fail.png')).toMatchObject({
      status: 'failed'
    })

    // A later legitimate publication still recovers it.
    uploadMocks.upload.mockResolvedValueOnce(
      uploadedResult('/tmp/plain-fail.png', '/host/agent-session-attachments/u18/plain.png')
    )
    currentOwnerState.pairingRevision = 6
    replaceRuntimeEnvironmentRevisions([{ id: 'q10', createdAt: 1, pairingRevision: 6 }], {
      retired: [],
      sameHost: [{ id: 'q10', fromRevision: 5, toRevision: 6 }]
    })
    await vi.waitFor(() =>
      expect(getNativeChatStagedUploadState('/tmp/plain-fail.png')).toBeUndefined()
    )
    expect(uploadMocks.upload).toHaveBeenCalledTimes(3)
  })

  it('lets a new owner retry after a same-number retirement while refusing the old one', async () => {
    uploadMocks.prepare.mockImplementation(prepareFromOwner((revision) => `rt-${revision}`))
    publishCatalog([sshCatalogRow(4, 57537, 'fp-1')], [sshCatalogRow(4, 57537, 'fp-1')])
    const oldRegistration = getRuntimeEnvironmentRegistration('env-ssh')
    publishCatalog([sshCatalogRow(4, 57537, 'fp-1')], [sshCatalogRow(5, 61720)])
    currentOwnerState.pairingRevision = 5
    host.state = 'reconnecting'
    await failStagedUpload('/tmp/old-owner.png', sshOwner(5))
    await vi.waitFor(() =>
      expect(getNativeChatStagedUploadState('/tmp/old-owner.png')).toMatchObject({
        status: 'failed'
      })
    )
    const classified = publishCatalog([sshCatalogRow(5, 61720)], [sshCatalogRow(5, 61720, 'fp-2')])
    expect(classified.retired).toEqual(['env-ssh'])
    const newRegistration = getRuntimeEnvironmentRegistration('env-ssh')
    expect(newRegistration).toBeDefined()
    expect(newRegistration).not.toBe(oldRegistration)

    // The old chip captured the pre-retirement registration: still refused.
    retryNativeChatStagedUpload('/tmp/old-owner.png')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(getNativeChatStagedUploadState('/tmp/old-owner.png')).toMatchObject({
      status: 'failed'
    })
    expect(uploadMocks.upload).toHaveBeenCalledTimes(1)

    // A new attachment captures the current registration: its retry targets this host.
    await failStagedUpload('/tmp/new-owner.png', {
      ...sshOwner(5),
      registration: newRegistration
    })
    uploadMocks.upload.mockResolvedValueOnce(
      uploadedResult('/tmp/new-owner.png', '/host/agent-session-attachments/u19/new-owner.png')
    )
    retryNativeChatStagedUpload('/tmp/new-owner.png')
    await vi.waitFor(() =>
      expect(getNativeChatStagedUploadState('/tmp/new-owner.png')).toBeUndefined()
    )
    expect(uploadMocks.upload).toHaveBeenCalledTimes(3)
    expect(uploadMocks.upload.mock.calls[2]?.[1]).toMatchObject({
      environmentId: 'env-ssh',
      sessionId: 'session-1',
      expectedEnvironmentPairingRevision: 5
    })
  })
})
