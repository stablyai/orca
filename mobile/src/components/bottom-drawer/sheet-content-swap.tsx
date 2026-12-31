import {
  isValidElement,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode
} from 'react'
import { StyleSheet, View } from 'react-native'
import { MotionView } from '../motion/css-transition'
import { MOTION_ROLES } from '../motion/motion-roles'
import { useMotionState } from '../motion/page-motion'
import { EASE_OUT } from '../motion/sheet-motion-values'
import { PagerScrollContext } from '../nav-bar/sheet-page-scroll'
import { RouteShownContext, useRouteShown } from '../../navigation/route-shown'

const { crossfadeMs, crossfadeOutMs } = MOTION_ROLES.contentSwap

type Content = {
  id: number
  type: unknown
  key: string | null
  /** What it last drew, and how far the sheet was scrolled, for drawing it on its way out. */
  last: ReactNode
  scroll: number
}

/** What React tells one child from another by. */
function identityOf(node: ReactNode): Pick<Content, 'type' | 'key'> {
  return isValidElement(node) ? { type: node.type, key: node.key } : { type: null, key: null }
}

function isContent(content: Content, node: ReactNode): boolean {
  const { type, key } = identityOf(node)
  return content.type === type && content.key === key
}

function contentOf(id: number, node: ReactNode): Content {
  return { id, ...identityOf(node), last: null, scroll: 0 }
}

/**
 * A sheet's content, where a menu gives way to the question it asks: when the child is another one, by
 * its type or `key`, the old fades out over the new fading in. Only the new one takes up room, so the
 * sheet eases to its height meanwhile.
 */
export function SheetContentSwap({ children }: { children: ReactNode }) {
  // Oldest first, and never reordered: content that comes back turns around where it is.
  const [{ shown, contents }, setSwap] = useState(() => ({
    shown: 0,
    contents: [contentOf(0, children)]
  }))
  const scroll = useContext(PagerScrollContext)
  const drawn = useRef(children)
  useLayoutEffect(() => {
    drawn.current = children
  })
  const current = contents.find((content) => content.id === shown)
  if (current && !isContent(current, children)) {
    const back = contents.find((content) => isContent(content, children))
    const next = back ?? contentOf((contents.at(-1)?.id ?? 0) + 1, children)
    // react-doctor-disable-next-line react-doctor/no-ref-current-in-render
    const left = { ...current, last: drawn.current, scroll: scroll?.offset.value ?? 0 }
    const kept = contents.map((content) => (content === current ? left : content))
    setSwap({ shown: next.id, contents: back ? kept : [...kept, next] })
  }
  const swapping = contents.length > 1
  useLayoutEffect(() => {
    if (!swapping) {
      return
    }
    scroll?.setOverflows?.(true)
    scroll?.scrollTo(0)
    return () => scroll?.setOverflows?.(false)
  }, [scroll, shown, swapping])
  const remove = useCallback(
    (id: number) =>
      setSwap((now) =>
        now.shown === id
          ? now
          : { ...now, contents: now.contents.filter((content) => content.id !== id) }
      ),
    []
  )
  return (
    <View>
      {contents.map((content) => (
        <ContentLayer
          key={content.id}
          id={content.id}
          shown={content.id === shown}
          first={!swapping}
          scroll={content.scroll}
          onGone={remove}
        >
          {content.id === shown ? children : content.last}
        </ContentLayer>
      ))}
    </View>
  )
}

function ContentLayer(props: {
  id: number
  shown: boolean
  /** Alone as it mounts: simply there. What replaces it mounts clear, for its fade to start from. */
  first: boolean
  scroll: number
  onGone: (id: number) => void
  children: ReactNode
}) {
  const { id, shown, onGone } = props
  const routeShown = useRouteShown()
  const [entered, setEntered] = useState(props.first)
  useLayoutEffect(() => setEntered(true), [])
  useEffect(() => {
    if (shown) {
      return
    }
    const gone = setTimeout(() => onGone(id), crossfadeOutMs)
    return () => clearTimeout(gone)
  }, [id, onGone, shown])
  const fade = useMotionState(
    { opacity: shown && entered ? 1 : 0 },
    { duration: shown ? crossfadeMs : crossfadeOutMs, curve: EASE_OUT }
  )
  return (
    <MotionView
      ref={fade.ref}
      style={[!shown && [styles.leaving, { top: -props.scroll }], fade.style]}
      pointerEvents={shown ? undefined : 'none'}
      aria-hidden={!shown}
    >
      {/* On its way out it no longer takes Back. */}
      <RouteShownContext value={routeShown && shown}>{props.children}</RouteShownContext>
    </MotionView>
  )
}

const styles = StyleSheet.create({
  leaving: { position: 'absolute', left: 0, right: 0 }
})
