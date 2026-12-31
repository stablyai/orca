import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { hostOs } from '../../../platform/host-os'
import { terminalTextZoom } from '../../document/terminal-text-unzoom'
import { terminalPageFontCss } from '../../fonts/terminal-page-font-css'
import {
  TERMINAL_FONT_PREVIEW_SAMPLE,
  terminalFontPreviewCss,
  terminalFontPreviewLook
} from './terminal-font-preview-html'
import { TerminalFontPreviewFrame } from './TerminalFontPreviewFrame'
import type { TerminalFontPreviewProps } from './terminal-font-preview-props'

const STYLE_ID = 'orca-terminal-font-preview-style'
const SCOPE = '.orca-terminal-font-preview'

/** The page draws the sample itself, with the font files its terminals use. */
export function TerminalFontPreview(props: TerminalFontPreviewProps) {
  const { textScale, fontStyle, columnsWidth, height } = props
  const ref = useRef<HTMLPreElement>(null)
  const [cellWidth, setCellWidth] = useState<number | null>(null)
  const look = terminalFontPreviewLook(textScale, fontStyle, hostOs() === 'ios')
  const { family, px, lineHeight, weight, bold } = look
  // The system font size scales page text; a terminal's stays the size it says.
  const zoom = useMemo(() => terminalTextZoom(document), [])

  useLayoutEffect(() => {
    if (document.getElementById(STYLE_ID) === null) {
      const style = document.createElement('style')
      style.id = STYLE_ID
      style.textContent = `${terminalPageFontCss()}\n${terminalFontPreviewCss(SCOPE)}`
      document.head.append(style)
    }
  }, [])
  useEffect(() => {
    let stale = false
    const measure = (): void => {
      const context = document.createElement('canvas').getContext('2d')
      if (stale || context === null || ref.current === null) {
        return
      }
      // As xterm sizes cells: canvas metrics of a W, floored to device pixels, height times the line spacing.
      context.font = `${weight} ${px}px ${family}`
      const metrics = context.measureText('W')
      const tall = metrics.fontBoundingBoxAscent + metrics.fontBoundingBoxDescent || px * 1.2
      const ratio = window.devicePixelRatio || 1
      const line = Math.floor(Math.ceil(tall * ratio) * lineHeight) / ratio
      ref.current.style.lineHeight = `${line / zoom}px`
      setCellWidth(Math.floor(metrics.width * ratio) / ratio)
    }
    void document.fonts.load(`${weight} ${px}px ${family}`).then(measure, measure)
    return () => {
      stale = true
    }
  }, [family, lineHeight, px, weight, zoom])

  const variables: Record<`--${string}`, string> = {
    '--f': family,
    '--s': `${px / zoom}px`,
    '--w': String(weight),
    '--bw': String(bold)
  }
  return (
    <TerminalFontPreviewFrame cellWidth={cellWidth} columnsWidth={columnsWidth} height={height}>
      <pre
        ref={ref}
        className={SCOPE.slice(1)}
        aria-hidden
        style={variables}
        // Orca's own fixed sample.
        dangerouslySetInnerHTML={{ __html: TERMINAL_FONT_PREVIEW_SAMPLE }}
      />
    </TerminalFontPreviewFrame>
  )
}
