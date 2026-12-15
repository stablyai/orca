import { afterEach, describe, expect, it, vi } from 'vitest'
import { AGENT_SESSION_ATTACHMENT_MAX_BYTES } from '../../../../../shared/agent-session/agent-session-attachments'
import { attachNativeChatLocalAttachmentPaths } from '../attachments/intake/native-chat-local-attachment-drop'
import {
  addIntakeRefusals,
  buildComposerUploadNotices,
  clearIntakeRefusals,
  dismissIntakeRefusal,
  dismissOverflowIntakeRefusals,
  getIntakeRefusals,
  nativeChatUploadDeliveryNoticeView
} from '../attachments/uploads/native-chat-upload-refusal-copy'
import { nativeChatUploadDeliveryNotice } from '../session/structured/delivery/structured-agent-session-delivery-notices'
import {
  failedState,
  oldHostUploadError,
  unreachableUploadError,
  uploadFailureReasonFromError,
  uploadResultFailureError
} from './native-chat-staged-upload-failure'
import {
  getNativeChatStagedUploadState,
  retryNativeChatStagedUpload,
  setNativeChatStagedUploadRetryHandler,
  setNativeChatStagedUploadState
} from './native-chat-staged-uploads'

const OWNER = {
  kind: 'runtime-session' as const,
  environmentId: 'env-demo',
  pairingRevision: 1,
  sessionId: 'sess-demo'
}
const SCOPE = 'test-intake-scope'

afterEach(() => {
  clearIntakeRefusals(SCOPE)
  setNativeChatStagedUploadState('/tmp/old-host.mov', undefined)
  setNativeChatStagedUploadState('/tmp/disconnect.mov', undefined)
  vi.restoreAllMocks()
})

describe('native chat intake refusals & upload failures', () => {
  it('blocks over-limit, missing, and unreadable files at intake while attaching valid siblings', async () => {
    const stat = vi.fn(async ({ filePath }: { filePath: string }) => {
      if (filePath.endsWith('big.mov')) {
        return {
          size: AGENT_SESSION_ATTACHMENT_MAX_BYTES + 1,
          isDirectory: false,
          mtime: 0,
          mode: 0o644
        }
      }
      if (filePath.endsWith('missing.pdf')) {
        throw new Error('ENOENT: no such file or directory')
      }
      if (filePath.endsWith('locked.zip')) {
        return { size: 1024, isDirectory: false, mtime: 0, mode: 0 }
      }
      return { size: 1024, isDirectory: false, mtime: 0, mode: 0o644 }
    })
    vi.stubGlobal('window', { api: { fs: { stat } } })
    const dropped: string[] = []
    const attached: string[] = []
    const setNotice = vi.fn()
    await attachNativeChatLocalAttachmentPaths({
      reserved: [
        { path: '/tmp/big.mov', chipId: 'c1' },
        { path: '/tmp/missing.pdf', chipId: 'c2' },
        { path: '/tmp/locked.zip', chipId: 'c3' },
        { path: '/tmp/good.txt', chipId: 'c4' }
      ],
      owner: OWNER,
      draftScopeKey: SCOPE,
      chips: {
        begin: () => null,
        resolve: () => true,
        drop: (id) => (dropped.push(id), true),
        attachReferences: () => true
      },
      claimedPaths: new Set(),
      isAbandoned: () => false,
      ownerStillCurrent: () => true,
      attachResolvedPaths: (paths) => attached.push(...paths),
      setNotice
    })
    expect(attached).toEqual(['/tmp/good.txt'])
    expect(dropped).toEqual(['c1', 'c2', 'c3'])
    expect(setNotice).not.toHaveBeenCalled()
    expect(getIntakeRefusals(SCOPE).map(({ id: _id, ...rest }) => rest)).toEqual([
      { kind: 'over-limit', name: 'big.mov', byteLength: AGENT_SESSION_ATTACHMENT_MAX_BYTES + 1 },
      { kind: 'missing', name: 'missing.pdf' },
      { kind: 'permission-denied', name: 'locked.zip' }
    ])
  })

  it('renders up to 3 refusal rows, collapses >3 into N more, and clears on dismiss or send', () => {
    addIntakeRefusals(SCOPE, [
      { kind: 'over-limit', name: 'demo-recording.mov', byteLength: 212 * 1024 * 1024 },
      { kind: 'missing', name: 'design-notes.pdf' },
      { kind: 'permission-denied', name: 'server-logs.zip' }
    ])
    const three = buildComposerUploadNotices({
      intakeRefusals: getIntakeRefusals(SCOPE),
      onDismissIntake: (id) => dismissIntakeRefusal(SCOPE, id),
      onDismissOverflow: () => dismissOverflowIntakeRefusals(SCOPE)
    })
    expect(three.map((n) => n.text)).toEqual([
      'demo-recording.mov is 212 MB, over the 50 MB limit. Attach a smaller copy.',
      'design-notes.pdf is no longer at its original path. Attach it again.',
      "Orca can't read server-logs.zip. Allow Orca to read it, then attach it again."
    ])
    expect(three.every((n) => n.onDismiss !== undefined)).toBe(true)

    addIntakeRefusals(SCOPE, [
      { kind: 'over-limit', name: 'screen-capture.mp4', byteLength: 96_000_000 },
      { kind: 'over-limit', name: 'test-data.tar', byteLength: 1_400_000_000 }
    ])
    const five = buildComposerUploadNotices({
      intakeRefusals: getIntakeRefusals(SCOPE),
      onDismissIntake: (id) => dismissIntakeRefusal(SCOPE, id),
      onDismissOverflow: () => dismissOverflowIntakeRefusals(SCOPE)
    })
    expect(five).toHaveLength(3)
    expect(five[2]?.text).toBe("3 more files weren't attached.")
    five[2]?.onDismiss?.()
    expect(getIntakeRefusals(SCOPE)).toHaveLength(2)

    clearIntakeRefusals(SCOPE)
    expect(getIntakeRefusals(SCOPE)).toHaveLength(0)
  })

  it('dedupes old-host rows with Update… and never retries permanent refusals', () => {
    const retried: string[] = []
    setNativeChatStagedUploadRetryHandler((_s, _o, p) => retried.push(p))
    const err = oldHostUploadError('old host')
    setNativeChatStagedUploadState('/tmp/old-host.mov', failedState('old host', SCOPE, OWNER, err))
    expect(getNativeChatStagedUploadState('/tmp/old-host.mov')).toMatchObject({
      status: 'failed',
      retryable: false,
      refusalKind: 'old-host'
    })
    retryNativeChatStagedUpload('/tmp/old-host.mov')
    expect(retried).toEqual([])

    addIntakeRefusals(SCOPE, [
      { kind: 'old-host', environmentId: 'env-demo' },
      { kind: 'old-host', environmentId: 'env-demo' }
    ])
    const updated: string[] = []
    const rows = buildComposerUploadNotices({
      intakeRefusals: getIntakeRefusals(SCOPE),
      hostLabel: () => 'demo-server',
      onUpdateHost: (env) => updated.push(env)
    })
    expect(rows).toHaveLength(1)
    expect(rows[0]?.text).toBe('demo-server needs a newer Orca to receive files.')
    expect(rows[0]?.action?.label).toBe('Update…')
    rows[0]?.action?.onClick()
    expect(updated).toEqual(['env-demo'])

    const skippedErr = uploadResultFailureError(
      { uploaded: [], skipped: [{ sourcePath: '/tmp/a.txt', reason: 'missing' }], failed: [] },
      '/tmp/a.txt'
    )
    expect(failedState(skippedErr.message, SCOPE, OWNER, skippedErr)).toMatchObject({
      retryable: false,
      refusalKind: 'missing'
    })
  })

  it('keeps disconnect retry in composer and Retry/Dismiss only on delivery line', () => {
    const disconnectState = {
      status: 'failed' as const,
      reason: "Can't reach demo-server.",
      scope: SCOPE,
      owner: OWNER,
      unreachable: true as const
    }
    const visible = buildComposerUploadNotices({
      entries: [{ path: '/tmp/disconnect.mov', state: disconnectState }],
      hostOfflineRowShown: false,
      hostLabel: () => 'demo-server'
    })
    expect(visible).toHaveLength(1)
    expect(visible[0]?.text).toBe(
      "disconnect.mov didn't finish uploading. Can't reach demo-server."
    )
    expect(visible[0]?.action?.label).toBe('Retry')

    expect(
      buildComposerUploadNotices({
        entries: [{ path: '/tmp/disconnect.mov', state: disconnectState }],
        hostOfflineRowShown: true,
        hostLabel: () => 'demo-server'
      })
    ).toEqual([])

    const reason = uploadFailureReasonFromError(unreachableUploadError('offline', 'env-demo'))
    expect(reason).toEqual({ unreachable: true, environmentId: 'env-demo' })
    const view = nativeChatUploadDeliveryNoticeView(reason!, undefined, () => 'demo-server')
    expect(view.text).toBe("Not sent: can't reach demo-server.")

    const onRetry = vi.fn()
    const onDismiss = vi.fn()
    const delivery = nativeChatUploadDeliveryNotice({
      uploadState: 'failed',
      uploadFailureReason: reason,
      onRetry,
      onDismiss
    })
    expect(delivery?.onRetry).toBe(onRetry)
    expect(delivery?.onDismiss).toBe(onDismiss)
    expect(delivery?.onEdit).toBeUndefined()
  })
})
