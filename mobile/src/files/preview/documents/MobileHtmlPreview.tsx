import { Modal, StyleSheet, Text, View } from 'react-native'
import { ChevronLeft, Maximize2, Minimize2 } from 'lucide-react-native'
import { useMemo, useState } from 'react'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import type { MobilePreviewMode } from './MobilePreviewSourceTabs'
import { useWindowSafeAreaInsets } from '../../../layout/side-safe-area'
import { NavBarButton } from '../../../components/nav-bar/NavBarButton'
import { useBackClaim } from '../../../navigation/use-back-claim'
import { useReduceMotion } from '../../../platform/accessibility/use-reduced-motion'
import { spacing, typography } from '../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../theme/themed-styles'
import { htmlPreviewWithInertLinks } from './html-preview-inert-links'
import { useHtmlPreviewLinkGrant } from './use-html-preview-link-grant'

export type MobileHtmlPreviewProps = {
  html: string
  // Rendered when the user flips to "Source" (the existing syntax view).
  renderSource: () => React.ReactNode
  /** Picked in the nav bar's Preview / Source switch. */
  mode: MobilePreviewMode
  /** Shown above the frame, e.g. a save failure the Source view would otherwise only show. */
  notice?: React.ReactNode
}

// Deny scripts/same-origin: artifact gets opaque origin without storage/cookies or shell bridge; native also rejects non-main-frame messages.
// Grant user-activated top navigation only after externalNavigation negotiation (C8.1/ruling 37.2): shell cancels tapped links and opens them externally.
// Chromium/WebKit probes allow human tap only; meta refresh/forms/_blank produce no top request and script navigation throws. Older shells render inert links as text.
export const MOBILE_HTML_PREVIEW_SANDBOX = 'allow-top-navigation-by-user-activation'

// Without externalNavigation, omit navigation sandbox token too: older shell cancels/drops taps. Keep this fence and html-preview-inert-links rewrite; neither replaces other.
export const MOBILE_HTML_PREVIEW_SEALED_SANDBOX = ''

// Use srcdoc: inherits shipped CSP without matching frame-src; blob is blocked by frame-src none and WebKit frame-ancestors none.
// Inherited img/font/connect/script policies still constrain artifact; https images can report view through fixed author URL, but scripts cannot add dynamic data.
// Shell Referrer-Policy:no-referrer is required: WebKit ignores iframe referrerPolicy for srcdoc images, unlike Chromium.
export function MobileHtmlPreview({ html, renderSource, mode, notice }: MobileHtmlPreviewProps) {
  const styles = useThemedStyles(stylesSheet)
  // Read immutable session grants once after init, before page mounts.
  const linksOpen = useHtmlPreviewLinkGrant()
  // Keep the rewrite across mode switches, but defer parsing until Preview is shown.
  const getPreviewHtml = useMemo(() => {
    let rendered: string | undefined
    return () => (rendered ??= linksOpen ? html : htmlPreviewWithInertLinks(html))
  }, [html, linksOpen])

  return (
    <View style={styles.container}>
      {/* Show author’s original source; inert-link rewrite is only this shell’s rendering policy. */}
      {mode === 'preview' ? (
        <>
          {notice}
          <View style={styles.frame}>
            <PreviewFrame html={getPreviewHtml()} linksOpen={linksOpen} />
          </View>
        </>
      ) : (
        renderSource()
      )}
    </View>
  )
}

export type MobileHtmlPreviewFullScreenButtonProps = {
  html: string
  /** The file name, shown on the full-screen view. */
  title: string
  /** Leaves the preview screen; absent where the preview has no back (a session tab). */
  onLeave?: () => void
}

// Ends the Preview / Source row: the sealed page's scroll is invisible to the shell, so chrome cannot collapse on scroll; full screen gives the page the screen instead.
export function MobileHtmlPreviewFullScreenButton({
  html,
  title,
  onLeave
}: MobileHtmlPreviewFullScreenButtonProps) {
  const t = useMobileTranslation()
  const [open, setOpen] = useState(false)
  return (
    <>
      <NavBarButton
        icon={Maximize2}
        accessibilityLabel={t(
          'components.htmlPreview.openFullScreen',
          'Open {{title}} full screen',
          { title }
        )}
        onPress={() => setOpen(true)}
      />
      {open ? (
        <HtmlPreviewFullScreen
          html={html}
          title={title}
          onExit={() => setOpen(false)}
          onLeave={
            onLeave
              ? () => {
                  setOpen(false)
                  onLeave()
                }
              : undefined
          }
        />
      ) : null}
    </>
  )
}

function HtmlPreviewFullScreen({
  html,
  title,
  onExit,
  onLeave
}: {
  html: string
  title: string
  onExit: () => void
  onLeave: (() => void) | undefined
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const insets = useWindowSafeAreaInsets()
  const reduceMotion = useReduceMotion()
  // In the web shell, system Back reaches the shell's claim stack, not this Modal: without a claim it leaves the screen underneath.
  useBackClaim(() => {
    onExit()
    return true
  })
  const linksOpen = useHtmlPreviewLinkGrant()
  const previewHtml = useMemo(
    () => (linksOpen ? html : htmlPreviewWithInertLinks(html)),
    [html, linksOpen]
  )
  return (
    <Modal
      visible
      animationType={reduceMotion ? 'fade' : 'slide'}
      presentationStyle="fullScreen"
      onRequestClose={onExit}
    >
      <View
        style={[
          styles.sheet,
          {
            paddingTop: insets.top,
            paddingRight: insets.right,
            paddingBottom: insets.bottom,
            paddingLeft: insets.left
          }
        ]}
      >
        <View style={styles.sheetHeader}>
          {onLeave ? (
            <NavBarButton
              icon={ChevronLeft}
              accessibilityLabel={t('common.back', 'Back')}
              onPress={onLeave}
            />
          ) : null}
          <Text style={styles.sheetTitle} numberOfLines={1}>
            {title}
          </Text>
          <NavBarButton
            icon={Minimize2}
            accessibilityLabel={t('components.htmlPreview.exitFullScreen', 'Exit full screen')}
            onPress={onExit}
          />
        </View>
        <View style={styles.frame}>
          <PreviewFrame html={previewHtml} linksOpen={linksOpen} />
        </View>
      </View>
    </Modal>
  )
}

// Use DOM iframe: RN has no primitive. Set srcdoc attribute to parse untrusted content only inside sealed frame.
function PreviewFrame({ html, linksOpen }: { html: string; linksOpen: boolean }) {
  const t = useMobileTranslation()
  return (
    <iframe
      title={t('components.htmlPreview.title', 'HTML preview')}
      sandbox={linksOpen ? MOBILE_HTML_PREVIEW_SANDBOX : MOBILE_HTML_PREVIEW_SEALED_SANDBOX}
      srcDoc={html}
      style={IFRAME_STYLE}
      // Prevent navigation referrer/opener access alongside sandbox’s window.open denial; WebKit subresource referrers still require shell header.
      referrerPolicy="no-referrer"
    />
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

const stylesSheet = themedStyleSheet((colors) => ({
  container: { flex: 1 },
  frame: { flex: 1, backgroundColor: '#ffffff' },
  sheet: { flex: 1, backgroundColor: colors.bgBase },
  sheetHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.borderSubtle
  },
  sheetTitle: {
    flex: 1,
    color: colors.textPrimary,
    fontSize: typography.bodySize,
    fontWeight: '600'
  }
}))
