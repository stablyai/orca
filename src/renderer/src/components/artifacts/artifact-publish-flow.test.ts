// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  ArtifactCloudOperation,
  ArtifactPublishResult,
  ArtifactWriteRequest
} from '#shared/artifacts/artifacts'
import { beginAsyncClipboardCopy } from '@/lib/clipboard/copy-clipboard-text'
import { publishArtifactFromSurface } from './artifact-publish-flow'

type Deferred<T> = { promise: Promise<T>; resolve: (v: T) => void; reject: (e: unknown) => void }
type PublishResult = ArtifactCloudOperation<ArtifactPublishResult>
type ConnectResult = { status: 'connected' | 'failed' } | null

function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const okResult = (fileName: string): PublishResult => ({
  status: 'ok',
  value: {
    change: 'created',
    item: {
      shareUrl: `https://share.example.invalid/a/${fileName}`,
      artifact: {
        version: 1,
        slug: fileName,
        title: null,
        originalFileName: fileName,
        sourceContentType: 'text/markdown',
        renderedContentType: 'text/html',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        expiresAt: '2026-02-01T00:00:00.000Z',
        byteSize: 16,
        deletedAt: null
      }
    }
  }
})

type HarnessState = {
  sharingEnabled: boolean
  publishedFiles: string[]
  copiedUrls: string[]
  toastErrors: string[]
  toastSuccesses: string[]
  pendingShares: Promise<unknown>[]
  pendingSettle: (() => void)[]
  onSettingsUpdate: (u: { artifactSharingEnabled?: boolean }) => Promise<void>
  onPublish: (req: ArtifactWriteRequest) => Promise<PublishResult>
  onConnect: () => Promise<ConnectResult>
}

const freshState = (): HarnessState => ({
  sharingEnabled: false,
  publishedFiles: [],
  copiedUrls: [],
  toastErrors: [],
  toastSuccesses: [],
  pendingShares: [],
  pendingSettle: [],
  onSettingsUpdate: async (u) => {
    if (typeof u.artifactSharingEnabled === 'boolean') {
      state.sharingEnabled = u.artifactSharingEnabled
    }
  },
  onPublish: async (req) => okResult(req.fileName),
  onConnect: async () => ({ status: 'connected' })
})

let state = freshState()
let windowFocused = true
let visibilityState: DocumentVisibilityState = 'visible'

const blurWindow = (): void => {
  windowFocused = false
  window.dispatchEvent(new Event('blur'))
}
const focusWindow = (): void => {
  windowFocused = true
  window.dispatchEvent(new Event('focus'))
}
const setVisibility = (next: DocumentVisibilityState): void => {
  visibilityState = next
  document.dispatchEvent(new Event('visibilitychange'))
}

vi.mock('sonner', () => ({
  toast: {
    error: (msg: string) => {
      state.toastErrors.push(msg)
    },
    success: (msg: string) => {
      state.toastSuccesses.push(msg)
    }
  }
}))
vi.mock('./artifact-link-actions', () => ({
  copyArtifactLink: async (url: string) => {
    state.copiedUrls.push(url)
    return true
  }
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async (_target: unknown, _method: string, req: ArtifactWriteRequest) => {
    state.publishedFiles.push(req.fileName)
    return state.onPublish(req)
  }
}))
vi.mock('@/store', () => ({
  useAppStore: {
    getState: () => ({
      settings: { artifactSharingEnabled: state.sharingEnabled },
      orcaProfileAuthStatus: { activeProfileId: 'demo', configured: true, state: 'connected' },
      updateSettingsOrThrow: (u: { artifactSharingEnabled?: boolean }) => state.onSettingsUpdate(u),
      connectCurrentOrcaProfile: () => state.onConnect()
    })
  }
}))

function holdSettingsWrite(target: boolean): { started: Deferred<void>; write: Deferred<void> } {
  const started = deferred<void>()
  const write = deferred<void>()
  state.pendingSettle.push(() => write.resolve())
  state.onSettingsUpdate = async (u) => {
    if (u.artifactSharingEnabled === target) {
      started.resolve()
      await write.promise
    }
    if (typeof u.artifactSharingEnabled === 'boolean') {
      state.sharingEnabled = u.artifactSharingEnabled
    }
  }
  return { started, write }
}

function startShare(
  fileName: string,
  opts: {
    turnOnSharing?: boolean
    isAbandoned?: () => boolean
    onUploadingChange?: (v: boolean) => void
    onPrepared?: () => void
    prepare?: () => Promise<void>
  } = {}
): ReturnType<typeof publishArtifactFromSurface> {
  const run = publishArtifactFromSurface(
    async () => {
      if (opts.prepare) {
        await opts.prepare()
      }
      opts.onPrepared?.()
      return {
        sourceKey: `/workspace/${fileName}`,
        content: `# ${fileName}`,
        contentType: 'text/markdown',
        fileName
      }
    },
    {
      turnOnSharing: opts.turnOnSharing ?? false,
      isAbandoned: opts.isAbandoned ?? (() => false),
      onUploadingChange: opts.onUploadingChange ?? (() => {})
    }
  )
  state.pendingShares.push(run)
  return run
}

async function startSecondShareDuringRollback(isAbandoned: () => boolean) {
  const { started: rollbackStarted, write: rollback } = holdSettingsWrite(false)
  state.onPublish = async (req) => {
    if (req.fileName === 'file-1.md') {
      throw new Error('upload failed')
    }
    return okResult(req.fileName)
  }
  const share1 = startShare('file-1.md', { turnOnSharing: true })
  await rollbackStarted.promise

  const file2Prepared = deferred<void>()
  const share2 = startShare('file-2.md', {
    isAbandoned,
    onPrepared: () => file2Prepared.resolve()
  })
  await file2Prepared.promise
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve()
  }
  return { share1, share2, rollback }
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  state = freshState()
  windowFocused = true
  visibilityState = 'visible'
  vi.spyOn(document, 'hasFocus').mockImplementation(() => windowFocused)
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibilityState)
})

afterEach(async () => {
  for (const settle of state.pendingSettle) {
    settle()
  }
  await Promise.allSettled(state.pendingShares)
  vi.restoreAllMocks()
})

describe('publishArtifactFromSurface abandonment and sharing rollback', () => {
  it('aborts without publishing or re-enabling when dismissed during a prior rollback', async () => {
    let file2Abandoned = false
    const { share1, share2, rollback } = await startSecondShareDuringRollback(() => file2Abandoned)
    file2Abandoned = true
    rollback.resolve()

    const [result1, result2] = await Promise.all([share1, share2])
    expect(result1).toBeNull()
    expect(result2).toBeNull()
    expect(state.publishedFiles).toEqual(['file-1.md'])
    expect(state.sharingEnabled).toBe(false)
    expect(state.copiedUrls).toEqual([])
    expect(state.toastSuccesses).toEqual([])
  })

  it('aborts and rolls back when dismissed while enabling sharing, on resolve or error', async () => {
    for (const outcome of ['resolve', 'reject'] as const) {
      const { started, write } = holdSettingsWrite(true)
      let abandoned = false
      const uploading: boolean[] = []
      const share = startShare(`${outcome}.md`, {
        turnOnSharing: true,
        isAbandoned: () => abandoned,
        onUploadingChange: (v) => {
          uploading.push(v)
        }
      })
      await started.promise
      abandoned = true
      if (outcome === 'resolve') {
        write.resolve()
      } else {
        write.reject(new Error('settings write failed'))
      }

      expect(await share).toBeNull()
      expect(uploading).not.toContain(true)
      expect(state.publishedFiles).toEqual([])
      expect(state.sharingEnabled).toBe(false)
      expect(state.toastSuccesses).toEqual([])
      expect(state.toastErrors).toEqual([])
    }
  })

  it('re-enables and publishes a non-abandoned share started during an earlier rollback', async () => {
    const { share1, share2, rollback } = await startSecondShareDuringRollback(() => false)
    rollback.resolve()

    const [result1, result2] = await Promise.all([share1, share2])
    expect(result1).toBeNull()
    expect(result2).toEqual({
      shareUrl: 'https://share.example.invalid/a/file-2.md',
      change: 'created',
      copied: true
    })
    expect(state.publishedFiles).toEqual(['file-1.md', 'file-2.md'])
    expect(state.sharingEnabled).toBe(true)
    expect(state.copiedUrls).toEqual(['https://share.example.invalid/a/file-2.md'])
  })

  it('rolls back sharing before browser sign-in finishes once a concurrent share exits', async () => {
    const started = { 'file-1.md': deferred<void>(), 'file-2.md': deferred<void>() }
    const publish = {
      'file-1.md': deferred<PublishResult>(),
      'file-2.md': deferred<PublishResult>()
    }
    const signInStarted = deferred<void>()
    const signIn = deferred<ConnectResult>()
    state.pendingSettle.push(
      () => publish['file-1.md'].resolve({ status: 'reconnect-required' }),
      () => publish['file-2.md'].resolve({ status: 'reconnect-required' }),
      () => signIn.resolve({ status: 'failed' })
    )
    state.onPublish = async (req) => {
      const key = req.fileName === 'file-1.md' ? 'file-1.md' : 'file-2.md'
      started[key].resolve()
      return publish[key].promise
    }
    state.onConnect = async () => {
      signInStarted.resolve()
      return signIn.promise
    }

    const share1 = startShare('file-1.md', { turnOnSharing: true })
    await started['file-1.md'].promise
    const share2 = startShare('file-2.md')
    await started['file-2.md'].promise

    publish['file-1.md'].resolve({ status: 'reconnect-required' })
    await signInStarted.promise
    expect(state.sharingEnabled).toBe(true)

    publish['file-2.md'].reject(new Error('upload failed'))
    expect(await share2).toBeNull()
    expect(state.sharingEnabled).toBe(false)

    signIn.resolve({ status: 'failed' })
    expect(await share1).toBeNull()
    expect(state.sharingEnabled).toBe(false)
  })
})

describe('publishArtifactFromSurface clipboard focus guard', () => {
  async function publishWhileInFlight(fileName: string, onInFlight: () => void) {
    state.sharingEnabled = true
    const started = deferred<void>()
    const upload = deferred<PublishResult>()
    state.pendingSettle.push(() => upload.resolve(okResult(fileName)))
    state.onPublish = () => {
      started.resolve()
      return upload.promise
    }
    const share = startShare(fileName)
    await started.promise
    onInFlight()
    upload.resolve(okResult(fileName))
    return share
  }

  it('skips auto-copy on blur or hide during upload, even after focus returns', async () => {
    const cases: [string, () => void][] = [
      ['blurred.md', blurWindow],
      [
        'round-trip.md',
        () => {
          blurWindow()
          focusWindow()
        }
      ],
      [
        'hidden.md',
        () => {
          setVisibility('hidden')
          setVisibility('visible')
        }
      ]
    ]
    for (const [fileName, leave] of cases) {
      windowFocused = true
      visibilityState = 'visible'
      const result = await publishWhileInFlight(fileName, leave)
      expect(result).toMatchObject({
        shareUrl: `https://share.example.invalid/a/${fileName}`,
        copied: false
      })
    }
    expect(state.copiedUrls).toEqual([])
  })

  it('skips auto-copy when focus leaves during preparation or reconnect sign-in', async () => {
    state.sharingEnabled = true
    const prepStarted = deferred<void>()
    const prep = deferred<void>()
    state.pendingSettle.push(() => prep.resolve())
    const slowPrep = startShare('slow-prep.md', {
      prepare: () => {
        prepStarted.resolve()
        return prep.promise
      }
    })
    await prepStarted.promise
    blurWindow()
    focusWindow()
    prep.resolve()
    expect(await slowPrep).toMatchObject({ copied: false })

    let attempt = 0
    state.onPublish = async (req) => {
      attempt += 1
      return attempt === 1 ? { status: 'reconnect-required' } : okResult(req.fileName)
    }
    state.onConnect = async () => {
      blurWindow()
      focusWindow()
      return { status: 'connected' }
    }
    expect(await startShare('reconnect.md')).toMatchObject({ copied: false })
    expect(attempt).toBe(2)
    expect(state.copiedUrls).toEqual([])
  })

  it('skips auto-copy when starting unfocused even if focus arrives mid-upload', async () => {
    windowFocused = false
    expect(await publishWhileInFlight('unfocused-start.md', focusWindow)).toMatchObject({
      copied: false
    })
    expect(state.copiedUrls).toEqual([])
  })

  it('preserves focused auto-copy and blur-tolerant default beginAsyncClipboardCopy', async () => {
    state.sharingEnabled = true
    expect(await startShare('focused.md')).toMatchObject({
      shareUrl: 'https://share.example.invalid/a/focused.md',
      copied: true
    })
    expect(state.copiedUrls).toEqual(['https://share.example.invalid/a/focused.md'])

    const explicitCopy = beginAsyncClipboardCopy()
    blurWindow()
    expect(explicitCopy()).toBe(true)
  })
})
