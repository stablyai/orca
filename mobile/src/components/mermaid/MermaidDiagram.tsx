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
import { View as HostView, StyleSheet, type HostInstance } from 'react-native'
import { Maximize2 } from 'lucide-react-native'
import { Pressable, ScrollView, Text as Span, View } from '../../ui/primitives'
import { Text } from '../../ui/components/Text'
import { Icon } from '../../ui/icon'
import { useUiColors } from '../../ui/theme/use-ui-colors'
import { markdownPressed } from '../markdown/mobile-markdown-styles'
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
  const colors = useUiColors()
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
      '--pele-bg': colors.popover,
      '--pele-fg': colors.foreground,
      '--pele-muted': colors.mutedForeground,
      '--pele-line': colors.mutedForeground,
      '--pele-surface': colors.background,
      '--pele-surface-alt': colors.card,
      '--pele-border': colors.input,
      '--pele-accent': colors.brand,
      '--pele-critical': colors.danger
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
          className="p-2"
          testID="mermaid-diagram-source"
        >
          <Span className="font-mono text-foreground" style={{ fontSize: base - 1 }}>
            {source}
          </Span>
        </ScrollView>
      </MermaidFrame>
    )
  }

  return (
    <MermaidFrame onExpand={drawnSvg ? () => setExpanded(true) : undefined}>
      {/* The header button is the accessible control; the drawing is a tap shortcut. */}
      <Pressable
        style={({ pressed }) => pressed && markdownPressed}
        accessible={false}
        disabled={!drawnSvg}
        onPress={() => setExpanded(true)}
      >
        {/* A plain host view: the effect above writes the SVG into the element its ref reaches. */}
        <HostView ref={hostRef} style={HOST_PADDING} />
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
  const colors = useUiColors()
  const t = useMobileTranslation()
  const expandLabel = t('components.mermaidDiagram.expand', 'Expand diagram')
  return (
    <View
      className="mb-2 overflow-hidden rounded-lg border-separator bg-card"
      style={HAIRLINE_BORDER}
      testID="mermaid-diagram"
    >
      <View
        className="flex-row items-center justify-between border-separator px-2 py-0.5"
        style={HAIRLINE_BOTTOM}
      >
        <Text variant="mono" tone="muted">
          mermaid
        </Text>
        {onExpand ? (
          <Pressable
            style={({ pressed }) => pressed && markdownPressed}
            onPress={onExpand}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={expandLabel}
          >
            <Icon icon={Maximize2} size={16} color={colors.mutedForeground} />
          </Pressable>
        ) : null}
      </View>
      {children}
    </View>
  )
}

// No rule reaches the SVG: pele emits it at its natural width with `max-width: 100%`.
const HOST_PADDING = { padding: 8 } as const
const HAIRLINE_BORDER = { borderWidth: StyleSheet.hairlineWidth } as const
const HAIRLINE_BOTTOM = { borderBottomWidth: StyleSheet.hairlineWidth } as const
