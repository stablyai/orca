import { useMemo } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { useRuntimeEnvironmentCapability } from '@/runtime/rpc/compatibility/use-runtime-environment-capability'
import {
  BROWSER_SITE_DISPLAY_RUNTIME_CAPABILITY,
  BROWSER_SITE_FIT_WIDTH_RUNTIME_CAPABILITY
} from '../../../../../shared/browser/runtime/browser-runtime-capabilities'
import type { BrowserPageSiteDisplay } from '../../../../../shared/browser/site-settings/browser-site-display'
import type { BrowserPageSiteDisplaySource } from '../assemble-chrome/toolbar/browser-page-site-display-source'
import type { RemoteBrowserStreamLifecycle } from './remote-browser-stream-lifecycle'
import type { RemoteBrowserRuntimeTarget } from './remote-browser-page-input-model'

/** Site zoom and color scheme live in the host's browser profile, so the host reads and changes them. */
export function useRemoteBrowserPageSiteDisplaySource({
  runtimeEnvironmentId,
  lifecycle,
  runtimeTarget,
  runtimeWorktree,
  streaming,
  onZoomed
}: {
  runtimeEnvironmentId: string
  lifecycle: RemoteBrowserStreamLifecycle
  runtimeTarget: () => RemoteBrowserRuntimeTarget | null
  runtimeWorktree: string
  /** The host has the page once frames arrive, so readers fetch its site settings then. */
  streaming: boolean
  /** Frames carry the new zoom too, but a static page may not repaint before the next click. */
  onZoomed: () => void
}): BrowserPageSiteDisplaySource | null {
  const supported = useRuntimeEnvironmentCapability(
    runtimeEnvironmentId,
    BROWSER_SITE_DISPLAY_RUNTIME_CAPABILITY
  )
  const fitWidthSupported = useRuntimeEnvironmentCapability(
    runtimeEnvironmentId,
    BROWSER_SITE_FIT_WIDTH_RUNTIME_CAPABILITY
  )
  return useMemo(() => {
    if (!supported || !streaming) {
      return null
    }
    const call = async (
      method:
        | 'browser.siteDisplay'
        | 'browser.zoom'
        | 'browser.setSiteColorScheme'
        | 'browser.setSiteFitWidth',
      params: Record<string, unknown> = {}
    ): Promise<BrowserPageSiteDisplay | null> => {
      const target = runtimeTarget()
      const page = lifecycle.tokens.remotePage
      if (!target || !page) {
        // Rejecting, not null, keeps readers on the value they last had.
        throw new Error('The remote page is not ready.')
      }
      return callRuntimeRpc<BrowserPageSiteDisplay | null>(
        target,
        method,
        { worktree: runtimeWorktree, page, ...params },
        { timeoutMs: 10_000, suppressFeatureInteraction: true }
      )
    }
    return {
      read: () => call('browser.siteDisplay'),
      zoom: async (direction) => {
        const display = await call('browser.zoom', { direction })
        onZoomed()
        return display
      },
      setColorScheme: (colorScheme) => call('browser.setSiteColorScheme', { colorScheme }),
      setFitWidth: fitWidthSupported
        ? (fitWidth) => call('browser.setSiteFitWidth', { fitWidth })
        : undefined
    }
  }, [fitWidthSupported, lifecycle, onZoomed, runtimeTarget, runtimeWorktree, streaming, supported])
}
