import { useMemo, useState } from 'react'
import DOMPurify from 'dompurify'
import { cn } from '@/lib/class-names'
import { INERT_HTML_FRAME_HEAD } from '@/lib/inert-html-frame-head'
import type { ModPaneNode } from '../../../../../shared/agent-session/mod-panes/tree/mod-pane-tree-model'

const FRAME_STYLE =
  '<style>html,body{margin:0;background:transparent;overflow:hidden}svg{display:block;max-width:100%}</style>'

// No `<a>`: a click would load its page inside the frame. SMIL never runs without scripts, so its
// motion is left out and the shapes stand at their own place rather than at its first step.
const SVG_ONLY = {
  USE_PROFILES: { svg: true, svgFilters: true },
  ADD_TAGS: ['style', 'use'],
  FORBID_TAGS: ['a', 'animatecolor', 'animatemotion', 'animatetransform'],
  FORCE_BODY: true
}

/** A mod's picture. One that reacts to the pointer also has its own document, seen while the
 *  pointer is on it: a frame without scripts, network or Orca's origin, where its CSS hover works.
 *  A frame does not always learn that the pointer left, so at rest the plain picture shows. */
export function NativeChatModSvg({
  node
}: {
  node: Extract<ModPaneNode, { kind: 'svg' }>
}): React.JSX.Element {
  const [pointed, setPointed] = useState(false)
  const { interactive } = node
  const srcDoc = useMemo(
    () =>
      interactive === null
        ? null
        : `${INERT_HTML_FRAME_HEAD}${FRAME_STYLE}${DOMPurify.sanitize(interactive, SVG_ONLY)}`,
    [interactive]
  )
  const picture = (
    <img
      src={node.src}
      alt={node.alt}
      draggable={false}
      // Still painted while the frame shows: a picture redrawn unpainted would restart its clocks.
      className={cn('max-w-full', pointed && srcDoc !== null && 'opacity-0')}
      style={{ width: node.width ?? undefined, height: node.height ?? undefined }}
    />
  )
  return srcDoc === null ? (
    picture
  ) : (
    <div
      // Its own width: a picture limited to its parent's would shrink to nothing in a tight row.
      className="relative max-w-full shrink-0"
      style={{ width: node.width ?? undefined }}
      onPointerEnter={() => setPointed(true)}
      onPointerLeave={() => setPointed(false)}
    >
      {picture}
      <iframe
        aria-hidden
        title={node.alt}
        // SECURITY: never add allow-same-origin or allow-scripts; plugin markup is untrusted.
        sandbox=""
        referrerPolicy="no-referrer"
        tabIndex={-1}
        srcDoc={srcDoc}
        className={cn(
          'absolute inset-0 size-full border-0 bg-transparent',
          // Out of the pointer's way at rest, so its arrival is always seen here.
          !pointed && 'pointer-events-none opacity-0'
        )}
        // A frame whose color-scheme differs from its document's paints an opaque canvas.
        style={{ colorScheme: 'light' }}
      />
    </div>
  )
}
