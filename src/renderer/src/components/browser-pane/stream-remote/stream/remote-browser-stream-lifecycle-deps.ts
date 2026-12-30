import type { RemoteBrowserPageSessionDeps } from '../remote-browser-page-session'
import type { RemoteBrowserPagePromptDeps } from '../remote-browser-page-prompts'
import type {
  RemoteBrowserScreencastEvents,
  RemoteBrowserScreencastSubscribe
} from './remote-browser-screencast-subscription'
import type { RemoteBrowserStreamStatus } from './remote-browser-stream-status'
import type {
  RemoteBrowserPaneIdentity,
  RemoteBrowserStreamToken,
  RemoteBrowserViewportSize
} from './remote-browser-stream-tokens'

export type RemoteBrowserStreamLifecycleDeps = Omit<RemoteBrowserPageSessionDeps, 'tokens'> &
  Omit<RemoteBrowserPagePromptDeps, 'callRpc'> & {
    identity: RemoteBrowserPaneIdentity
    subscribeScreencast: RemoteBrowserScreencastSubscribe
    /** Cached `browser.screencast.v1` capability check; skips `status.get` when already known. */
    supportsScreencast?: (environmentId: string) => boolean | undefined
    waitForViewportSize: () => Promise<RemoteBrowserViewportSize | null>
    readViewportSize: () => RemoteBrowserViewportSize | null
    syncViewport: (pageId: string) => Promise<void>
    getDeviceScaleFactor: () => number
    // Publish one status so busy, notice and reconnect cannot disagree; only the lifecycle knows the remaining retry budget.
    setStatus: (status: RemoteBrowserStreamStatus) => void
    clearFrame: () => void
    handleFrameBytes: (token: RemoteBrowserStreamToken, bytes: Uint8Array<ArrayBufferLike>) => void
    /** What the stream reports beyond frames: the page's cursor, an agent's pointer and its driver. */
    viewerEvents: Pick<RemoteBrowserScreencastEvents, 'onPointer' | 'onAgentCursor' | 'onDriver'>
  }
