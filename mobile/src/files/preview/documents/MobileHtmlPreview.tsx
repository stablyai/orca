import { MobileNativeDocPreview } from './MobileNativeDocPreview'
import { useWorkspaceDocPreview } from './use-workspace-doc-preview'
import { isMobileHtmlPath } from '../../../mobile-web-shell/bridge/native-capabilities/bridge-doc-preview-verb'
import { MobileStateButton } from '../../../components/feedback/MobileStateView'
import { useMemo, useState } from 'react'
import { View } from 'react-native'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { MobilePreviewSourceTabs, type MobilePreviewMode } from './MobilePreviewSourceTabs'
import { themedStyleSheet, useThemedStyles } from '../../../theme/themed-styles'
import { htmlPreviewWithInertLinks } from './html-preview-inert-links'
import { useHtmlPreviewLinkGrant } from './use-html-preview-link-grant'

export type MobileHtmlPreviewProps = {
  html: string
  worktreeId?: string
  entryRelativePath?: string
  onOpenSharedDesktop?: () => void
  // Rendered when the user flips to "Source" (the existing syntax view).
  renderSource: () => React.ReactNode
  /** Source for a line-targeted open, so the target line is what shows first. */
  initialMode?: MobilePreviewMode
  /** Shown above the frame, e.g. a save failure the Source view would otherwise only show. */
  notice?: React.ReactNode
}

// Deny scripts/same-origin: artifact gets opaque origin without storage/cookies or shell bridge; native also rejects non-main-frame messages.
// Grant user-activated top navigation only after externalNavigation negotiation (C8.1/ruling 37.2): shell cancels tapped links and opens them externally.
// Chromium/WebKit probes allow human tap only; meta refresh/forms/_blank produce no top request and script navigation throws. Older shells render inert links as text.
export const MOBILE_HTML_PREVIEW_SANDBOX = 'allow-top-navigation-by-user-activation'

// Without externalNavigation, omit navigation sandbox token too: older shell cancels/drops taps. Keep this fence and html-preview-inert-links rewrite; neither replaces other.
export const MOBILE_HTML_PREVIEW_SEALED_SANDBOX = ''

// The policy is also needed when srcdoc is rendered outside the native shell.
const SRCDOC_POLICY = `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'">`

export function MobileHtmlPreview({
  html,
  worktreeId,
  entryRelativePath,
  onOpenSharedDesktop,
  renderSource,
  initialMode = 'preview',
  notice
}: MobileHtmlPreviewProps) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const { bridge, executionHost } = useWorkspaceDocPreview()
  const [mode, setMode] = useState<MobilePreviewMode>(initialMode)
  // Read immutable session grants once after init, before page mounts.
  const linksOpen = useHtmlPreviewLinkGrant()
  // Keep the rewrite across mode switches, but defer parsing until Preview is shown.
  const getPreviewHtml = useMemo(() => {
    let rendered: string | undefined
    return () => (rendered ??= linksOpen ? html : htmlPreviewWithInertLinks(html))
  }, [html, linksOpen])

  const fallback = () => <PreviewFrame html={getPreviewHtml()} linksOpen={linksOpen} />
  return (
    <View style={styles.container}>
      <MobilePreviewSourceTabs
        mode={mode}
        onModeChange={setMode}
        previewLabel={t('components.htmlPreview.previewRenderedHtml', 'Preview rendered HTML')}
        action={
          onOpenSharedDesktop && bridge ? (
            <MobileStateButton
              inRow
              label={t('browser.previewMode.sharedDesktop', 'Shared desktop')}
              onPress={onOpenSharedDesktop}
            />
          ) : null
        }
        sourceLabel={t('components.htmlPreview.viewHtmlSource', 'View HTML source')}
      />
      {/* Show author’s original source; inert-link rewrite is only this shell’s rendering policy. */}
      {mode === 'preview' ? (
        <>
          {notice}
          {bridge && worktreeId && entryRelativePath && isMobileHtmlPath(entryRelativePath) ? (
            <MobileNativeDocPreview
              bridge={bridge}
              sourceRevision={html}
              source={{ worktreeId, entryRelativePath, executionHost }}
              fallback={fallback}
            />
          ) : (
            fallback()
          )}
        </>
      ) : (
        renderSource()
      )}
    </View>
  )
}

// Use DOM iframe: RN has no primitive. Set srcdoc attribute to parse untrusted content only inside sealed frame.
function PreviewFrame({ html, linksOpen }: { html: string; linksOpen: boolean }) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  return (
    <View style={styles.frame}>
      <iframe
        title={t('components.htmlPreview.title', 'HTML preview')}
        sandbox={linksOpen ? MOBILE_HTML_PREVIEW_SANDBOX : MOBILE_HTML_PREVIEW_SEALED_SANDBOX}
        srcDoc={SRCDOC_POLICY + html}
        style={IFRAME_STYLE}
        // Prevent navigation referrer/opener access alongside sandbox’s window.open denial; WebKit subresource referrers still require shell header.
        referrerPolicy="no-referrer"
      />
    </View>
  )
}

/** A DOM style, not a `StyleSheet` entry: this element is an `iframe` and not a react-native view. */
const IFRAME_STYLE = {
  border: 'none',
  width: '100%',
  height: '100%',
  // The artifact decides its own background; an unset one here would show the panel through it.
  backgroundColor: '#ffffff'
} as const

const stylesSheet = themedStyleSheet(() => ({
  container: { flex: 1 },
  frame: { flex: 1, backgroundColor: '#ffffff' }
}))
