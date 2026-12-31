import {
  createContext,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  type ComponentProps
} from 'react'
import { Platform, ScrollView, type ScrollViewInstance } from 'react-native'
import { MobileNativeChatDisclosureContext } from './mobile-native-chat-disclosure-store'

const RootAddress = createContext<{ id: string; address: string } | null>(null)

export function MobileNativeChatOwnedScrollView({
  positionKey,
  rootIdentity = positionKey,
  children,
  ...props
}: Omit<ComponentProps<typeof ScrollView>, 'ref'> & {
  positionKey: string
  rootIdentity?: string
}) {
  const store = useContext(MobileNativeChatDisclosureContext)
  const parent = useContext(RootAddress)
  const id = parent ? `${parent.id}/${rootIdentity}` : rootIdentity
  const address = parent ? `${parent.address}/${positionKey}` : positionKey
  const value = useMemo(() => ({ id, address }), [id, address])
  const roots = store?.roots
  const scroll = useRef<ScrollViewInstance>(null)
  const release = useRef<(() => void) | undefined>(undefined)
  useLayoutEffect(
    () => () => {
      release.current?.()
      release.current = undefined
    },
    [roots, id]
  )
  useLayoutEffect(() => {
    if (Platform.OS !== 'web' || !roots) {
      return
    }
    const node: unknown = scroll.current?.getScrollableNode()
    if (
      typeof HTMLElement !== 'undefined' &&
      node instanceof HTMLElement &&
      node.firstElementChild !== null
    ) {
      release.current = roots.register(id, node, node.firstElementChild, address)
      roots.layout(id, address)
    }
  })
  return (
    <ScrollView {...props} ref={scroll}>
      <RootAddress.Provider value={value}>{children}</RootAddress.Provider>
    </ScrollView>
  )
}
