import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type RefCallback
} from 'react'
import { invalidateNativeChatDockFit } from '../../pane/dock/native-chat-dock-fit'

const RegisterSlotContext = createContext<RefCallback<HTMLElement> | null>(null)
const SlotContext = createContext<HTMLElement | null>(null)
const SETTLE_FALLBACK_MS = 280

function isCollapseTarget(target: EventTarget | null): target is HTMLElement {
  return (
    target instanceof HTMLElement &&
    (target.dataset.slot === 'collapsible-content' || target.dataset.slot === 'collapse')
  )
}

/** Shares the tray stack's Tasks portal slot between the transcript and the dock. */
export function NativeChatComposerTrayProvider({
  children
}: {
  children: ReactNode
}): React.JSX.Element {
  const [slot, setSlot] = useState<HTMLElement | null>(null)
  return (
    <RegisterSlotContext.Provider value={setSlot}>
      <SlotContext.Provider value={slot}>{children}</SlotContext.Provider>
    </RegisterSlotContext.Provider>
  )
}

/** Current Tasks portal target inside a chat pane, or unhosted outside one. */
export function useNativeChatComposerTasksSlot(): {
  hosted: boolean
  slot: HTMLElement | null
} {
  const hosted = useContext(RegisterSlotContext) !== null
  const slot = useContext(SlotContext)
  return { hosted, slot }
}

/** Unified composer tray stack holding Tasks, Goal, MCP, and Queue directly above the dock footer. */
export function NativeChatComposerTrayStack({
  children
}: {
  children?: ReactNode
}): React.JSX.Element {
  const registerSlot = useContext(RegisterSlotContext)
  const stackRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const stack = stackRef.current
    if (!stack) {
      return
    }
    const active = new Set<HTMLElement>()
    let settleTimer: number | null = null
    const clearSettleTimer = (): void => {
      if (settleTimer !== null) {
        window.clearTimeout(settleTimer)
        settleTimer = null
      }
    }
    const settleAll = (): void => {
      clearSettleTimer()
      if (active.size === 0) {
        return
      }
      active.clear()
      stack.removeAttribute('data-native-chat-dock-animating')
      invalidateNativeChatDockFit(stack)
    }
    const matchesEvent = (event: Event): event is Event & { target: HTMLElement } => {
      if (
        event.type.startsWith('transition') &&
        'propertyName' in event &&
        event.propertyName !== 'grid-template-rows'
      ) {
        return false
      }
      return isCollapseTarget(event.target)
    }
    const begin = (event: Event): void => {
      if (!matchesEvent(event)) {
        return
      }
      active.add(event.target)
      stack.setAttribute('data-native-chat-dock-animating', '')
      clearSettleTimer()
      settleTimer = window.setTimeout(settleAll, SETTLE_FALLBACK_MS)
    }
    const end = (event: Event): void => {
      if (!matchesEvent(event) || !active.delete(event.target)) {
        return
      }
      for (const element of active) {
        if (!element.isConnected) {
          active.delete(element)
        }
      }
      if (active.size === 0) {
        clearSettleTimer()
        stack.removeAttribute('data-native-chat-dock-animating')
        invalidateNativeChatDockFit(stack)
      }
    }
    stack.addEventListener('animationstart', begin)
    stack.addEventListener('transitionrun', begin)
    stack.addEventListener('animationend', end)
    stack.addEventListener('animationcancel', end)
    stack.addEventListener('transitionend', end)
    stack.addEventListener('transitioncancel', end)
    return () => {
      stack.removeEventListener('animationstart', begin)
      stack.removeEventListener('transitionrun', begin)
      stack.removeEventListener('animationend', end)
      stack.removeEventListener('animationcancel', end)
      stack.removeEventListener('transitionend', end)
      stack.removeEventListener('transitioncancel', end)
      settleAll()
    }
  }, [])

  return (
    <div
      ref={stackRef}
      data-native-chat-composer-tray-stack=""
      className="@container/composer-tray-stack shrink-0 bg-chat-pane last:pb-3 [&:not(:has([data-composer-tray-row]))]:hidden"
    >
      <div data-native-chat-composer-tray-gutter="" className="native-chat-composer-gutter pt-2">
        <div
          data-native-chat-composer-tray-column=""
          className="mx-auto w-full max-w-(--chat-content-max-width)"
        >
          <div
            data-native-chat-composer-tray-frame=""
            className="pointer-events-auto overflow-hidden rounded-xl border border-chat-composer-border bg-muted text-xs text-muted-foreground"
          >
            <div
              data-native-chat-tasks-slot=""
              data-composer-tray-item=""
              className="empty:hidden"
              ref={registerSlot}
            />
            {children}
          </div>
        </div>
      </div>
    </div>
  )
}
