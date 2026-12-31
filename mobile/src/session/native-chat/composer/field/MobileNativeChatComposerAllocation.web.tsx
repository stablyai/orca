import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import { View, type HostInstance } from 'react-native'
import {
  useMobileNativeChatLowerGeometry,
  useMobileNativeChatLowerRegion
} from '../../lower-region/mobile-native-chat-lower-region-context'
import {
  composerFieldAllowance,
  composerMenuRoom,
  type ComposerMenuIntrinsicSize
} from '../menus/mobile-native-chat-composer-menu-size'
import type {
  ComposerAllocation,
  ComposerAllocationProps
} from './MobileNativeChatComposerAllocation'
import { COMPOSER_BOX_EDGE } from './mobile-native-chat-composer-styles'
import { hasChatDismissZonePublisher } from '../../../../mobile-web-shell/bridge/page-geometry/bridge-chat-dismiss-zone'
import { ChatDismissZoneReporter } from '../use-chat-dismiss-zone'

const AllocationContext = createContext<ComposerAllocation | null>(null)

export function useMobileNativeChatComposerAllocation() {
  return useContext(AllocationContext)
}

export function MobileNativeChatComposerAllocation({
  anchorRef,
  fieldRef,
  hasMenu,
  children
}: ComposerAllocationProps) {
  const { allocationHeight } = useMobileNativeChatLowerGeometry()
  const lower = useMobileNativeChatLowerRegion()
  const reserveRef = useRef<HostInstance>(null)
  const menuWasShown = useRef(false)
  const [active, setActive] = useState(false)
  const [intrinsic, setIntrinsic] = useState<ComposerMenuIntrinsicSize | null>(null)
  const [chrome, setChrome] = useState(0)
  const onIntrinsic = useCallback((next: ComposerMenuIntrinsicSize) => {
    setIntrinsic((current) =>
      current?.content === next.content &&
      current.chrome === next.chrome &&
      current.firstGroup === next.firstGroup
        ? current
        : next
    )
  }, [])
  useLayoutEffect(() => {
    const anchor: unknown = anchorRef.current
    const field: unknown = fieldRef.current
    if (!(anchor instanceof HTMLElement) || !(field instanceof HTMLElement)) {
      return
    }
    const group = anchor.closest<HTMLElement>('[data-testid="queued-card-editor"]') ?? anchor
    const box = field.closest('[data-testid="native-chat-composer"]')
    const content = box?.firstElementChild
    if (!box || !content) {
      return
    }
    const height = (element: Element) => element.getBoundingClientRect().height
    const measure = () => {
      const reserved: unknown = reserveRef.current
      const reservedHeight = reserved instanceof HTMLElement ? height(reserved) : 0
      if (height(group) > 0 && height(field) > 0) {
        // The box may be held mid-ease, so its content stands in for it: the held height feeds back into the field's.
        const boxHeight = height(content) + 2 * COMPOSER_BOX_EDGE
        const outside = height(group) - height(box) - reservedHeight
        setChrome(Math.max(0, Math.ceil(outside + boxHeight - height(field))))
      }
    }
    measure()
    const observer = new ResizeObserver(measure)
    for (const element of [group, content, field]) {
      observer.observe(element)
    }
    return () => observer.disconnect()
  }, [anchorRef, fieldRef])
  const measured = lower && allocationHeight !== null
  const menu =
    active && hasMenu && measured ? composerMenuRoom(intrinsic, allocationHeight, chrome) : null
  const reservation = menu?.laidOut ? menu.height : 0
  const fieldMaxHeight = measured
    ? composerFieldAllowance(allocationHeight, chrome, menu?.height ?? 0)
    : undefined
  useLayoutEffect(() => {
    lower?.layoutChanged()
    const anchor: unknown = anchorRef.current
    if (
      hasMenu !== menuWasShown.current &&
      anchor instanceof HTMLElement &&
      anchor.contains(anchor.ownerDocument.activeElement)
    ) {
      lower?.reveal(anchor, hasMenu ? 'menu' : 'edit')
    }
    menuWasShown.current = hasMenu
  })
  const value = useMemo(
    () => ({ reserveRef, reservation, fieldMaxHeight, onActiveChange: setActive, onIntrinsic }),
    [reservation, fieldMaxHeight, onIntrinsic]
  )
  return (
    <AllocationContext value={value}>
      {children}
      {hasChatDismissZonePublisher() ? (
        <ChatDismissZoneReporter anchorRef={anchorRef} menuOpen={hasMenu} />
      ) : null}
    </AllocationContext>
  )
}

export function MobileNativeChatComposerMenuReservation() {
  const allocation = useMobileNativeChatComposerAllocation()
  return allocation ? (
    <View
      ref={allocation.reserveRef}
      pointerEvents="none"
      testID="native-chat-composer-menu-reservation"
      style={{ height: allocation.reservation, flexShrink: 0 }}
    />
  ) : null
}
