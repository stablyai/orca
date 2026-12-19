import type { ModPaneNode } from '../../../../../src/shared/agent-session/mod-panes/tree/mod-pane-tree-model'
import {
  decodeSvgBase64,
  readSvgIntrinsicSize,
  type SvgIntrinsicSize
} from '../../../../../src/shared/file-preview/svg-document'

export type ModSvgNode = Extract<ModPaneNode, { kind: 'svg' }>

const FALLBACK_SIZE = { width: 300, height: 150 }

export function modSvgMarkup({ src }: ModSvgNode): string | null {
  return decodeSvgBase64(src.slice(src.indexOf(',') + 1))
}

function frameOf({ width, height }: ModSvgNode, own: SvgIntrinsicSize) {
  const drawnWidth = width ?? (height ? (height * own.width) / own.height : own.width)
  const drawnHeight = height ?? (drawnWidth * own.height) / own.width
  return { width: drawnWidth, maxWidth: '100%', aspectRatio: drawnWidth / drawnHeight } as const
}

/** Its own size or the mod's, kept in shape when the phone is narrower. */
export function modSvgFrame(node: ModSvgNode, markup: string | null) {
  const own = (markup && readSvgIntrinsicSize(markup)) || FALLBACK_SIZE
  const frame = frameOf(node, own)
  // A size written past what a number holds comes out infinite or zero, which no view can take.
  const drawable = [frame.width, frame.aspectRatio].every(
    (value) => Number.isFinite(value) && value > 0
  )
  return drawable ? frame : frameOf(node, FALLBACK_SIZE)
}
