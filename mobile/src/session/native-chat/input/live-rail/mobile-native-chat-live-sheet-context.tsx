import {
  createContext,
  useContext,
  useMemo,
  useState,
  useLayoutEffect,
  useRef,
  type ComponentRef,
  type RefObject,
  type ReactNode
} from 'react'
import { AccessibilityInfo, Platform, type View, type ScrollView } from 'react-native'
import type { LiveRailTask } from './mobile-native-chat-live-rail-model'
type Targets = ReadonlySet<string>
export type MobileNativeChatLiveSheet = {
  open: boolean
  targets?: Targets
  setOpen: (open: boolean, targets?: Targets) => void
}

/** The Running sheet's open state, held above both the rail and the transcript so a background
 *  task's row in the chat opens the same sheet its pill does. */
export const MobileNativeChatLiveSheetContext = createContext<MobileNativeChatLiveSheet | null>(
  null
)

export function MobileNativeChatLiveSheetProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<boolean | Targets>(false)
  const sheet = useMemo<MobileNativeChatLiveSheet>(
    () => ({
      open: !!state,
      targets: typeof state === 'boolean' ? undefined : state,
      setOpen: (open, targets) => setState(open && (targets ?? true))
    }),
    [state]
  )
  return (
    <MobileNativeChatLiveSheetContext.Provider value={sheet}>
      {children}
    </MobileNativeChatLiveSheetContext.Provider>
  )
}

/** Opens the Running sheet, or null outside a chat that draws the rail. */
export function useMobileNativeChatOpenLiveSheet(targets?: Targets): (() => void) | null {
  const sheet = useContext(MobileNativeChatLiveSheetContext)
  return useMemo(() => (sheet ? () => sheet.setOpen(true, targets) : null), [sheet, targets])
}

export type FocusTitle = { titleRef?: RefObject<ComponentRef<typeof View> | null> }
export function useRunningTaskFocus(tasks: readonly LiveRailTask[]): {
  scroll: RefObject<ComponentRef<typeof ScrollView> | null>
  title: RefObject<ComponentRef<typeof View> | null>
  first: LiveRailTask | undefined
} {
  const targets = useContext(MobileNativeChatLiveSheetContext)?.targets
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null)
  const title = useRef<ComponentRef<typeof View>>(null)
  const holds = (task: LiveRailTask) => !task.row.settled && targets?.has(task.row.id)
  const first =
    targets && (tasks.find((task) => holds(task) && task.stopId !== null) ?? tasks.find(holds))
  useLayoutEffect(() => {
    const label = title.current
    if (!label || !targets) {
      return
    }
    const content = scroll.current?.getInnerViewRef?.()
    if (content) {
      label.measureLayout(content, (_, y) =>
        scroll.current?.scrollTo({ y: Math.max(0, y - 16), animated: false })
      )
      if (Platform.OS === 'web') {
        label.focus()
      } else {
        AccessibilityInfo.sendAccessibilityEvent(label, 'focus')
      }
    }
  }, [targets])
  return { scroll, title, first }
}
