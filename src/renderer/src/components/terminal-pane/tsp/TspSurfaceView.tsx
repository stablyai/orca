// Draws one TSP surface: scrollable `main` transcript, `dock` pinned under it, `layer` overlays above both.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type {
  TspHostSessionView,
  TspSurfaceSnapshot,
  TspViewCommand
} from '../../../../../shared/tsp/tsp-document-contract'
import { NATIVE_CHAT_TRANSCRIPT_COLUMN_CLASS } from '@/components/native-chat/appearance/native-chat-appearance-style'
import { TspChildren } from './TspNodeView'
import {
  TspRenderContext,
  useTspNode,
  useTspRenderContext,
  type TspRenderContextValue
} from './tsp-render-context'
import { TSP_ELEMENTS } from './tsp-element-registry'
import { TspFollowBottom, runTspViewCommand } from './tsp-pane-scroll'
import type { TspOpenLink } from './tsp-pane-link-open'

/** Region nodes' own kind and props are ignored: draw only their children. */
function TspRegionChildren({ id }: { id: string | undefined }): React.JSX.Element | null {
  const node = useTspNode(id)
  return node ? <TspChildren node={node} /> : null
}

function TspSurfaceLayout({ surfaceId }: { surfaceId: string }): React.JSX.Element {
  const { document } = useTspRenderContext()
  // Re-render when the root's child list (the regions) changes.
  useTspNode(surfaceId)
  const rootRef = useRef<HTMLDivElement>(null)
  const scrollerRef = useRef<HTMLDivElement>(null)
  const columnRef = useRef<HTMLDivElement>(null)
  const follow = useMemo(() => new TspFollowBottom(), [])
  const mainId = document.getRegionId('main')
  const dockId = document.getRegionId('dock')
  const layerId = document.getRegionId('layer')

  useLayoutEffect(() => {
    const scroller = scrollerRef.current
    const column = columnRef.current
    if (!scroller || !column) {
      return
    }
    follow.onContentResize(scroller)
    const observer = new ResizeObserver(() => follow.onContentResize(scroller))
    observer.observe(column)
    observer.observe(scroller)
    return () => observer.disconnect()
  }, [follow])

  const runCommand = useCallback(
    (command: TspViewCommand) => {
      const root = rootRef.current
      const scroller = scrollerRef.current
      if (root && scroller) {
        follow.noteCommandScroll()
        runTspViewCommand(command, root, scroller)
      }
    },
    [follow]
  )
  // Reveal and scroll commands wait until React has committed their frame's nodes, then run in order.
  const pendingCommands = useRef<TspViewCommand[]>([])
  const [commandBatch, setCommandBatch] = useState(0)
  useLayoutEffect(() => {
    const commands = pendingCommands.current
    pendingCommands.current = []
    for (const command of commands) {
      runCommand(command)
    }
  }, [commandBatch, runCommand])

  useEffect(
    () =>
      document.subscribeCommands((command) => {
        pendingCommands.current.push(command)
        setCommandBatch((batch) => batch + 1)
      }),
    [document]
  )

  return (
    <div
      ref={rootRef}
      data-tsp-surface={surfaceId}
      className="relative flex min-h-0 min-w-0 flex-1 flex-col text-chat-foreground"
    >
      <div
        ref={scrollerRef}
        data-tsp-scroll=""
        className="scrollbar-sleek min-h-0 flex-1 overflow-y-auto [overflow-anchor:none] [scrollbar-gutter:stable_both-edges]"
        onScroll={(event) => follow.onScroll(event.currentTarget)}
      >
        <div ref={columnRef} className={NATIVE_CHAT_TRANSCRIPT_COLUMN_CLASS}>
          <div className="flex min-w-0 flex-col gap-3 py-4">
            <TspRegionChildren id={mainId} />
          </div>
        </div>
      </div>
      {dockId ? (
        <div data-tsp-dock="" className="shrink-0 pb-3">
          <div className={NATIVE_CHAT_TRANSCRIPT_COLUMN_CLASS}>
            <TspRegionChildren id={dockId} />
          </div>
        </div>
      ) : null}
      {layerId ? (
        <div
          data-tsp-layer=""
          className="pointer-events-none absolute inset-0 overflow-hidden [&>*]:pointer-events-auto"
        >
          <TspRegionChildren id={layerId} />
        </div>
      ) : null}
    </div>
  )
}

export function TspSurfaceView({
  session,
  surface,
  openLink
}: {
  session: TspHostSessionView
  surface: TspSurfaceSnapshot
  openLink: TspOpenLink
}): React.JSX.Element | null {
  const document = session.getDocument(surface.id)
  const value = useMemo<TspRenderContextValue | null>(
    () =>
      document
        ? {
            session,
            surfaceId: surface.id,
            document,
            readOnly: surface.closed,
            openLink,
            elements: TSP_ELEMENTS
          }
        : null,
    [session, surface.id, surface.closed, document, openLink]
  )
  if (!value) {
    return null
  }
  return (
    <TspRenderContext.Provider value={value}>
      <TspSurfaceLayout key={surface.id} surfaceId={surface.id} />
    </TspRenderContext.Provider>
  )
}
