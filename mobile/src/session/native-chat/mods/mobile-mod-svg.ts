import type { ModPaneNode } from '../../../../../src/shared/agent-session/mod-panes/tree/mod-pane-tree-model'
import {
  decodeSvgBase64,
  readSvgIntrinsicSize
} from '../../../../../src/shared/file-preview/svg-document'

export type ModSvgNode = Extract<ModPaneNode, { kind: 'svg' }>

const FALLBACK_SIZE = { width: 300, height: 150 }

export function modSvgMarkup({ src }: ModSvgNode): string | null {
  return decodeSvgBase64(src.slice(src.indexOf(',') + 1))
}

/** Its own size or the mod's, kept in shape when the phone is narrower. */
export function modSvgFrame(node: ModSvgNode, markup: string | null) {
  const read = markup === null ? null : readSvgIntrinsicSize(markup)
  // A mod may write a size past what a number holds, which no view can take.
  const own = read && Number.isFinite(read.width / read.height) ? read : FALLBACK_SIZE
  const width = node.width ?? (node.height ? (node.height * own.width) / own.height : own.width)
  const height = node.height ?? (width * own.height) / own.width
  return { width, maxWidth: '100%', aspectRatio: width / height } as const
}
