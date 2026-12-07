import type { MobileTerminalLinkBridgeForwarder } from '../../../components/markdown/links/markdown-terminal-link-handler'
import { translate } from '../../../i18n/mobile-i18n'
import { getMobilePalette, radii, spacing } from '../../../theme/mobile-theme'
import type { BridgeTerminalOpenParams } from '../native-capabilities/bridge-terminal-open-verb'

const UNSUPPORTED_NOTICE_MS = 3_500

export function terminalLinkUpdateRequiredCopy(): string {
  return translate('bots.terminalLink.updateRequired', 'Update Orca to open terminal links.')
}

/** Builds the WebView page's terminal-link handler: forwards when granted, or shows an update notice on older shells. */
export function createPageTerminalLinkBridge(args: {
  hasTerminalOpenGrant: boolean
  callTerminalOpen: (params: BridgeTerminalOpenParams) => Promise<unknown>
  defaultHostId?: string | null
  onUnsupported: () => void
}): MobileTerminalLinkBridgeForwarder {
  if (!args.hasTerminalOpenGrant) {
    return () => {
      args.onUnsupported()
    }
  }
  return (reference, origin) => {
    void args
      .callTerminalOpen({
        handle: reference.handle,
        environment: reference.environment,
        origin: origin
          ? {
              hostId: origin.hostId,
              ...(origin.executionHost ? { executionHost: origin.executionHost } : {})
            }
          : args.defaultHostId
            ? { hostId: args.defaultHostId }
            : null
      })
      .catch(() => {})
  }
}

/** Shows a transient page-side notice matching TransientToast when an older shell lacks `native.terminal.open`. */
export function createPageTerminalLinkUnsupportedNotifier(): () => void {
  let hostEl: HTMLDivElement | null = null
  let hideTimer: ReturnType<typeof setTimeout> | null = null

  return () => {
    if (typeof document === 'undefined' || !document.body) {
      return
    }
    const colors = getMobilePalette()
    if (!hostEl) {
      hostEl = document.createElement('div')
      hostEl.setAttribute('role', 'status')
      hostEl.setAttribute('aria-live', 'polite')
      hostEl.style.cssText =
        `position:fixed;left:0;right:0;bottom:calc(env(safe-area-inset-bottom, 0px) + ${String(spacing.lg)}px);` +
        `padding:0 ${String(spacing.lg)}px;display:flex;justify-content:center;pointer-events:none;z-index:2147483647`
      document.body.append(hostEl)
    }
    const pill = document.createElement('div')
    pill.style.cssText =
      `background:${colors.bgRaised};border:1px solid ${colors.borderSubtle};color:${colors.textPrimary};` +
      `font:13px/1.38 system-ui,-apple-system,sans-serif;padding:${String(spacing.sm)}px ${String(spacing.lg)}px;` +
      `border-radius:${String(radii.surface)}px;max-width:100%;text-align:center`
    pill.textContent = terminalLinkUpdateRequiredCopy()
    hostEl.replaceChildren(pill)
    if (hideTimer !== null) {
      clearTimeout(hideTimer)
    }
    hideTimer = setTimeout(() => {
      hideTimer = null
      hostEl?.remove()
      hostEl = null
    }, UNSUPPORTED_NOTICE_MS)
  }
}
