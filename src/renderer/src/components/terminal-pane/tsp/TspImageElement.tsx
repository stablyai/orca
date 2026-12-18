// `image`: an uploaded blob or a builtin mark, sized by `w`/`h` and bounded by `max`.
import type { TspDocNode } from '../../../../../shared/tsp/tsp-document-contract'
import { readNumber, readString } from '../../../../../shared/tsp/tsp-prop-readers'
import { OmpIcon } from '@/components/agent/icons/agent-icon-glyphs'
import { TspChildren } from './TspNodeView'
import { useTspBlobUrl } from './tsp-render-context'
import { tspBoxDomProps, useTspBoxProps } from './use-tsp-box-props'

// omp asks for its mark at terminal scale (128 for the welcome lockup); the chat draws it smaller.
const BUILTIN_MAX_PX = 44

function TspImageElement({ node }: { node: TspDocNode }): React.JSX.Element {
  const box = useTspBoxProps(node)
  const url = useTspBlobUrl(readString(node.props, 'blob'))
  const alt = readString(node.props, 'alt') ?? ''
  const w = readNumber(node.props, 'w')
  const h = readNumber(node.props, 'h')
  if (readString(node.props, 'builtin') === 'omp') {
    return (
      <span
        {...tspBoxDomProps(box)}
        role="img"
        aria-label={alt || 'omp'}
        className="inline-flex shrink-0"
      >
        <OmpIcon size={Math.min(w ?? BUILTIN_MAX_PX, BUILTIN_MAX_PX)} />
      </span>
    )
  }
  return (
    <span
      {...tspBoxDomProps(box)}
      className="relative inline-flex max-w-full shrink-0 overflow-hidden rounded-md"
      style={{ maxWidth: '100%', ...box.style }}
    >
      {url ? (
        <img
          src={url}
          alt={alt}
          width={w}
          height={h}
          className="block h-auto max-w-full object-contain"
        />
      ) : (
        // Reserve the image's box until its bytes arrive.
        <span
          role="img"
          aria-label={alt}
          className="block animate-pulse rounded-md bg-muted motion-reduce:animate-none"
          style={{ width: w ?? 96, height: h ?? (w ? w * 0.6 : 64), maxWidth: '100%' }}
        />
      )}
      {node.children.length > 0 ? (
        <span className="absolute inset-0">
          <TspChildren node={node} />
        </span>
      ) : null}
    </span>
  )
}

export const TSP_IMAGE_ELEMENTS = { image: TspImageElement }
