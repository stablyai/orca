import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  PREVIEW_ABANDONED_HOLD_CAP_MS,
  PREVIEW_CAPTURE_TIMEOUT_MS,
  createBrowserAgentPreviewCaptureHandler,
  type BrowserAgentPreviewHandlerDeps,
  type PreviewCaptureGuest,
  type PreviewCaptureImage
} from './browser-agent-preview-ipc'
import { BROWSER_AGENT_PREVIEW_MAX_WIDTH } from '#shared/browser/automation/browser-agent-preview-contract'

type MockSender = { id: number }

type MockImage = PreviewCaptureImage & {
  resize: ReturnType<
    typeof vi.fn<(options: { width: number; quality: 'good' }) => PreviewCaptureImage>
  >
  toJPEG: ReturnType<typeof vi.fn<(quality: number) => Buffer>>
}

function createMockImage(width: number, height: number, bytes = 'jpeg-bytes'): MockImage {
  const image: MockImage = {
    isEmpty: () => false,
    getSize: () => ({ width, height }),
    resize: vi.fn(({ width: nextWidth }) =>
      createMockImage(nextWidth, Math.round((height * nextWidth) / width), bytes)
    ),
    toJPEG: vi.fn(() => Buffer.from(bytes))
  }
  return image
}

function createMockGuest(
  id: number,
  capturePage: () => Promise<PreviewCaptureImage>,
  options: { destroyed?: boolean; type?: string } = {}
): PreviewCaptureGuest {
  return {
    id,
    isDestroyed: () => options.destroyed === true,
    getType: () => options.type ?? 'webview',
    capturePage
  }
}

function createSender(id = 7): { sender: MockSender } {
  return { sender: { id } }
}

function createHarness(
  overrides: Partial<BrowserAgentPreviewHandlerDeps<MockSender, PreviewCaptureGuest>> = {}
) {
  const releasePaint = vi.fn()
  const holdPaintForCapture = vi.fn(() => releasePaint)
  const invalidateGuest = vi.fn()
  const occupyCaptureLane = vi.fn()
  const deps: BrowserAgentPreviewHandlerDeps<MockSender, PreviewCaptureGuest> = {
    isTrustedRenderer: vi.fn(() => true),
    isAgentUsingPage: vi.fn(() => true),
    hasLoadError: vi.fn(() => false),
    getAuthorizedGuest: vi.fn(() => null),
    holdPaintForCapture,
    isCaptureLaneBusy: vi.fn(() => false),
    occupyCaptureLane,
    invalidateGuest,
    captureOffscreen: vi.fn((_guest, run) => run()),
    ...overrides
  }
  return {
    deps,
    releasePaint,
    holdPaintForCapture,
    invalidateGuest,
    occupyCaptureLane,
    handler: createBrowserAgentPreviewCaptureHandler(deps)
  }
}

describe('browser-agent-preview-ipc', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('rejects untrusted renderers, malformed payloads, idle pages, and unauthorized guests', async () => {
    const guest = createMockGuest(10, async () => createMockImage(800, 600))

    const untrusted = createHarness({
      isTrustedRenderer: () => false,
      getAuthorizedGuest: () => guest
    })
    expect(
      await untrusted.handler(createSender(), { browserPageId: 'p1', maxWidth: 400 })
    ).toBeNull()

    const idle = createHarness({
      isAgentUsingPage: () => false,
      getAuthorizedGuest: () => guest
    })
    expect(await idle.handler(createSender(), { browserPageId: 'p1', maxWidth: 400 })).toBeNull()

    const badArgs = createHarness({ getAuthorizedGuest: () => guest })
    expect(await badArgs.handler(createSender(), null)).toBeNull()
    expect(await badArgs.handler(createSender(), { browserPageId: '' })).toBeNull()

    const noGuest = createHarness({ getAuthorizedGuest: () => null })
    expect(await noGuest.handler(createSender(), { browserPageId: 'p1', maxWidth: 400 })).toBeNull()
  })

  it('captures, holds paint, invalidates webviews, occupies the capture lane, downscales, and releases paint', async () => {
    const rawImage = createMockImage(1440, 900, 'raw-frame')
    const guest = createMockGuest(42, async () => rawImage)
    const { handler, holdPaintForCapture, releasePaint, invalidateGuest, occupyCaptureLane } =
      createHarness({
        getAuthorizedGuest: () => guest
      })

    const frame = await handler(createSender(9), { browserPageId: 'page-1', maxWidth: 600 })

    expect(holdPaintForCapture).toHaveBeenCalledWith(42)
    expect(invalidateGuest).toHaveBeenCalledWith(guest, true)
    expect(occupyCaptureLane).toHaveBeenCalledTimes(1)
    expect(rawImage.resize).toHaveBeenCalledWith({ width: 600, quality: 'good' })
    expect(releasePaint).toHaveBeenCalledTimes(1)
    expect(frame).toEqual({
      dataUrl: `data:image/jpeg;base64,${Buffer.from('raw-frame').toString('base64')}`,
      width: 600,
      height: 375
    })
  })

  it('clamps maxWidth to [160, BROWSER_AGENT_PREVIEW_MAX_WIDTH] and defaults omitted width to max', async () => {
    const huge = createMockImage(2000, 1000)
    const guest = createMockGuest(11, async () => huge)
    const { handler } = createHarness({ getAuthorizedGuest: () => guest })

    const tiny = await handler(createSender(), { browserPageId: 'p1', maxWidth: 20 })
    expect(tiny?.width).toBe(160)

    const capped = await handler(createSender(), { browserPageId: 'p1', maxWidth: 4000 })
    expect(capped?.width).toBe(BROWSER_AGENT_PREVIEW_MAX_WIDTH)

    const defaulted = await handler(createSender(), { browserPageId: 'p1' })
    expect(defaulted?.width).toBe(BROWSER_AGENT_PREVIEW_MAX_WIDTH)
  })

  it('skips webview guests with a load error and skips when the shared capture lane is busy', async () => {
    const capturePage = vi.fn(async () => createMockImage(800, 600))
    const guest = createMockGuest(15, capturePage)

    const errored = createHarness({
      getAuthorizedGuest: () => guest,
      hasLoadError: () => true
    })
    expect(await errored.handler(createSender(), { browserPageId: 'p1', maxWidth: 400 })).toBeNull()
    expect(capturePage).not.toHaveBeenCalled()

    const busyLane = createHarness({
      getAuthorizedGuest: () => guest,
      isCaptureLaneBusy: () => true
    })
    expect(
      await busyLane.handler(createSender(), { browserPageId: 'p1', maxWidth: 400 })
    ).toBeNull()
    expect(capturePage).not.toHaveBeenCalled()
  })

  it('skips overlapping captures for the same guest and caps abandoned paint holds after timeout', async () => {
    let settleCapture!: (value: PreviewCaptureImage) => void
    const stuckCapture = new Promise<PreviewCaptureImage>((resolve) => {
      settleCapture = resolve
    })
    const guest = createMockGuest(99, () => stuckCapture)
    const { handler, releasePaint } = createHarness({
      getAuthorizedGuest: () => guest
    })

    const first = handler(createSender(), { browserPageId: 'p1', maxWidth: 400 })
    // A second concurrent request for the same guest must skip immediately.
    const second = await handler(createSender(), { browserPageId: 'p1', maxWidth: 400 })
    expect(second).toBeNull()

    await vi.advanceTimersByTimeAsync(PREVIEW_CAPTURE_TIMEOUT_MS)
    expect(await first).toBeNull()
    // Guard and paint hold outlive the 2s timeout until either settlement or the abandoned hold cap.
    expect(releasePaint).not.toHaveBeenCalled()
    expect(await handler(createSender(), { browserPageId: 'p1', maxWidth: 400 })).toBeNull()

    await vi.advanceTimersByTimeAsync(PREVIEW_ABANDONED_HOLD_CAP_MS)
    expect(releasePaint).toHaveBeenCalledTimes(1)

    // Settling the hung capture later must not double-release the paint hold.
    settleCapture(createMockImage(400, 300))
    await vi.advanceTimersByTimeAsync(0)
    expect(releasePaint).toHaveBeenCalledTimes(1)
  })

  it('returns null and releases paint on empty images or capture rejection', async () => {
    const emptyImage: PreviewCaptureImage = {
      isEmpty: () => true,
      getSize: () => ({ width: 0, height: 0 }),
      resize: vi.fn(),
      toJPEG: vi.fn(() => Buffer.alloc(0))
    }
    const emptyGuest = createMockGuest(21, async () => emptyImage)
    const emptyHarness = createHarness({ getAuthorizedGuest: () => emptyGuest })
    expect(
      await emptyHarness.handler(createSender(), { browserPageId: 'p1', maxWidth: 400 })
    ).toBeNull()
    expect(emptyHarness.releasePaint).toHaveBeenCalledTimes(1)

    const failingGuest = createMockGuest(22, async () => {
      throw new Error('gpu lost')
    })
    const failHarness = createHarness({ getAuthorizedGuest: () => failingGuest })
    expect(
      await failHarness.handler(createSender(), { browserPageId: 'p1', maxWidth: 400 })
    ).toBeNull()
    expect(failHarness.releasePaint).toHaveBeenCalledTimes(1)
  })
})
