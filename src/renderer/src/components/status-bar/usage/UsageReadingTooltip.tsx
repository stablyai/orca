import React, {
  createContext,
  useContext,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState
} from 'react'
import { flushSync } from 'react-dom'
import * as Slot from 'radix-ui/slot'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { FullSpentBarContext } from './usage-meter'

const UsageReadingSurfaceContext = createContext(false)

/** Whether usage readings show in tooltips here; chat and Settings keep browser titles. */
export function useUsageReadingSurface(): boolean {
  return useContext(UsageReadingSurfaceContext)
}

/** The status bar's usage area and its popovers: fast usage tooltips, and spent limits fill their bar. */
export function UsageReadingSurface({
  children
}: {
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <UsageReadingSurfaceContext value>
      <FullSpentBarContext value>
        <TooltipProvider delayDuration={100} skipDelayDuration={300}>
          {children}
        </TooltipProvider>
      </FullSpentBarContext>
    </UsageReadingSurfaceContext>
  )
}

function ReadingText({ read }: { read: () => string }): string {
  return read()
}

/** Wraps one chip, line or row with its exact reading; elsewhere the element gets `title` instead. */
export function UsageReadingTooltip({
  read,
  title,
  children
}: {
  read: () => string
  title?: string | null
  children: React.ReactElement
}): React.JSX.Element {
  if (!useUsageReadingSurface()) {
    return title ? <Slot.Root title={title}>{children}</Slot.Root> : children
  }
  return <TooltipOnFirstHover read={read}>{children}</TooltipOnFirstHover>
}

type TriggerProps = React.HTMLAttributes<HTMLElement> & { ref?: React.Ref<HTMLElement> }

/** A list has dozens of lines and shows one tooltip, so a line's mounts when it is first pointed at. */
function TooltipOnFirstHover({
  read,
  children
}: {
  read: () => string
  children: React.ReactElement
}): React.JSX.Element {
  const lineRef = useRef<HTMLElement>(null)
  const triggerRef = useRef<TriggerProps>({})
  const [mounted, setMounted] = useState(false)
  return (
    <>
      <Slot.Root
        ref={lineRef}
        onPointerMove={(event) => {
          if (!mounted) {
            // Why now: the tooltip must see this very move, or a still pointer would never open it.
            flushSync(() => setMounted(true))
          }
          triggerRef.current.onPointerMove?.(event)
        }}
        onPointerLeave={(event) => triggerRef.current.onPointerLeave?.(event)}
        onPointerDown={(event) => triggerRef.current.onPointerDown?.(event)}
        onClick={(event) => triggerRef.current.onClick?.(event)}
      >
        {children}
      </Slot.Root>
      {mounted ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <LineAsTrigger lineRef={lineRef} triggerRef={triggerRef} />
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={6} className="whitespace-pre-line">
            {/* Why a component: it mounts, and so formats, only while the tooltip is open. */}
            <ReadingText read={read} />
          </TooltipContent>
        </Tooltip>
      ) : null}
    </>
  )
}

/** Makes the line already on screen the tooltip's trigger; wrapping it later would replace its element. */
function LineAsTrigger({
  lineRef,
  triggerRef,
  ref,
  ...props
}: TriggerProps & {
  lineRef: React.RefObject<HTMLElement | null>
  triggerRef: React.RefObject<TriggerProps>
}): null {
  useImperativeHandle(ref, () => lineRef.current!, [lineRef])
  const describedBy = props['aria-describedby']
  useLayoutEffect(() => {
    triggerRef.current = props
  })
  useLayoutEffect(() => {
    const line = lineRef.current
    if (line && describedBy) {
      line.setAttribute('aria-describedby', describedBy)
      return () => line.removeAttribute('aria-describedby')
    }
    return undefined
  }, [lineRef, describedBy])
  return null
}
