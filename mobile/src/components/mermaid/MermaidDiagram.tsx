import {
  memo,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode
} from 'react'
import { Pressable, ScrollView, StyleSheet, Text, View, type HostInstance } from 'react-native'
import { Maximize2 } from 'lucide-react-native'
import { radii, spacing, typography, pressedStyle } from '../../theme/mobile-theme'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { hexToRgb, mix, rgbaToHex } from '../../../../src/shared/color/rgba-contrast'
import {
  readableMermaidLabels,
  standaloneMermaidSvg
} from '../../../../src/shared/document-preview/mermaid-diagram'
import {
  readSvgIntrinsicSize,
  svgMarkupDataUri
} from '../../../../src/shared/file-preview/svg-document'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { MobileImageViewer } from '../../files/media/presentation/MobileImageViewer'
import { pageMermaidRenderer } from './mermaid-page-renderer'

export type MermaidDiagramProps = {
  source: string
  base: number
}

// Source is a JS string argument, never inline-script interpolation; labels are escaped by pele and the SVG is sanitized.
export const MermaidDiagram = memo(function MermaidDiagram({ source, base }: MermaidDiagramProps) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const hostRef = useRef<HostInstance>(null)
  // Pele IDs may only hold letters, digits, - and _.
  const idPrefix = `orca-mermaid-${useId().replace(/[^\w-]/g, '')}`
  // Remember failing source, not flag, so next source need not clear failure through effect.
  const [failedSource, setFailedSource] = useState<string | null>(null)
  const [expanded, setExpanded] = useState(false)
  const [expandedSvg, setExpandedSvg] = useState<string | null>(null)
  const renderer = useSyncExternalStore(pageMermaidRenderer.subscribe, () =>
    pageMermaidRenderer.read(source)
  )

  useEffect(() => {
    if (renderer) {
      return
    }
    let disposed = false
    pageMermaidRenderer.load(source).catch(() => !disposed && setFailedSource(source))
    return () => {
      disposed = true
    }
  }, [renderer, source])

  const drawnSvg = useMemo(() => {
    try {
      return renderer?.(source, idPrefix).svg ?? null
    } catch {
      return null
    }
  }, [idPrefix, renderer, source])
  const failed = renderer === null ? failedSource === source : drawnSvg === null

  useLayoutEffect(() => {
    // react-native-web renders View as a div and forwards the ref to it.
    const host = hostRef.current
    if (host instanceof HTMLElement && drawnSvg) {
      host.innerHTML = drawnSvg
      return () => host.replaceChildren()
    }
  }, [drawnSvg])

  useLayoutEffect(() => {
    const host = hostRef.current
    const drawing = host instanceof HTMLElement ? host.querySelector('svg') : null
    if (!(host instanceof HTMLElement) || !drawing) {
      return
    }
    // The drawing reads these, so a scheme switch recolours it without pele drawing it again.
    const theme: Record<string, string> = {
      '--pele-bg': colors.bgRaised,
      '--pele-fg': colors.textPrimary,
      '--pele-muted': colors.textMuted,
      '--pele-line': colors.textSecondary,
      '--pele-surface': colors.bgBase,
      '--pele-surface-alt': colors.bgPanel,
      // A plain colour: color-mix() is missing from the older Android WebViews the page supports.
      '--pele-border': rgbaToHex(mix(hexToRgb(colors.textPrimary), hexToRgb(colors.bgRaised), 28)),
      '--pele-accent': colors.accentBlue,
      '--pele-critical': colors.statusRed
    }
    for (const [name, value] of Object.entries(theme)) {
      host.style.setProperty(name, value)
    }
    readableMermaidLabels(drawing)
  }, [colors, drawnSvg])

  useLayoutEffect(() => {
    const drawing = hostRef.current instanceof HTMLElement && hostRef.current.querySelector('svg')
    // An open viewer shows an image, which can't follow the page's colours on its own.
    setExpandedSvg(expanded && drawing ? standaloneMermaidSvg(drawing).svg : null)
  }, [colors, drawnSvg, expanded])

  if (failed) {
    return (
      <MermaidFrame>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={styles.fallbackScroll}
          testID="mermaid-diagram-source"
        >
          <Text style={[styles.fallbackText, { fontSize: base - 1 }]}>{source}</Text>
        </ScrollView>
      </MermaidFrame>
    )
  }

  return (
    <MermaidFrame onExpand={drawnSvg ? () => setExpanded(true) : undefined}>
      {/* The header button is the accessible control; the drawing is a tap shortcut. */}
      <Pressable
        style={({ pressed }) => pressed && pressedStyle}
        accessible={false}
        disabled={!drawnSvg}
        onPress={() => setExpanded(true)}
      >
        <View ref={hostRef} style={styles.host} />
      </Pressable>
      {expandedSvg ? (
        <ExpandedDiagram svg={expandedSvg} onClose={() => setExpanded(false)} />
      ) : null}
    </MermaidFrame>
  )
})

function ExpandedDiagram({ svg, onClose }: { svg: string; onClose: () => void }) {
  const t = useMobileTranslation()
  // An <img> never runs the markup, and the viewer redraws the vector at every zoom.
  const uri = useMemo(() => svgMarkupDataUri(svg), [svg])
  const size = useMemo(() => readSvgIntrinsicSize(svg), [svg])
  return (
    <MobileImageViewer
      uri={uri}
      size={size}
      upscale
      label={t('components.mermaidDiagram.label', 'Mermaid diagram')}
      onClose={onClose}
    />
  )
}

/** The frame and label, so a diagram and its fallback sit in the same box. */
function MermaidFrame({ children, onExpand }: { children: ReactNode; onExpand?: () => void }) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const expandLabel = t('components.mermaidDiagram.expand', 'Expand diagram')
  return (
    <View style={styles.frame} testID="mermaid-diagram">
      <View style={styles.label}>
        <Text style={styles.labelText}>mermaid</Text>
        {onExpand ? (
          <Pressable
            style={({ pressed }) => pressed && pressedStyle}
            onPress={onExpand}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={expandLabel}
          >
            <Maximize2 size={13} color={colors.textSecondary} strokeWidth={2} />
          </Pressable>
        ) : null}
      </View>
      {children}
    </View>
  )
}

// No rule reaches the SVG: pele emits it at its natural width with `max-width: 100%`.
const stylesSheet = themedStyleSheet((colors) => ({
  frame: {
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle,
    borderRadius: radii.surface,
    marginBottom: spacing.sm,
    overflow: 'hidden',
    backgroundColor: colors.bgRaised
  },
  label: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.sm,
    paddingVertical: 2,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.borderSubtle,
    backgroundColor: colors.bgPanel
  },
  labelText: {
    color: colors.textSecondary,
    fontSize: 11,
    fontFamily: typography.monoFamily
  },
  host: { padding: spacing.sm },
  fallbackScroll: { padding: spacing.sm },
  fallbackText: { color: colors.textPrimary, fontFamily: typography.monoFamily }
}))
