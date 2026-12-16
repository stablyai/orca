import React, { createContext, useContext, useLayoutEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'

/** How far the header action steps down: full label, short label, no icon, icon only. */
export type HeaderActionFit = 0 | 1 | 2 | 3

const FitContext = createContext<HeaderActionFit>(0)
const NEXT_FIT: Record<HeaderActionFit, HeaderActionFit> = { 0: 1, 1: 2, 2: 3, 3: 3 }

/**
 * Picks the first form of the header action that keeps the row from overflowing. It starts over
 * at the full label whenever the row width or the action (`fitKey`) changes.
 */
export function useHeaderActionFit(fitKey: string) {
  const rowRef = useRef<HTMLDivElement | null>(null)
  const [width, setWidth] = useState(0)
  // A label measured in a fallback font is wider, so a loaded font measures again.
  const [fontLoads, setFontLoads] = useState(0)
  const [step, setStep] = useState<{ key: string; fit: HeaderActionFit }>({ key: '', fit: 0 })
  const key = `${width}|${fontLoads}|${fitKey}`
  const fit = step.key === key ? step.fit : 0
  useLayoutEffect(() => {
    const el = rowRef.current
    if (!el) {
      return
    }
    const observer = new ResizeObserver(() => setWidth(Math.round(el.clientWidth)))
    observer.observe(el)
    const fonts = document.fonts
    const onFonts = () => setFontLoads((n) => n + 1)
    fonts?.addEventListener('loadingdone', onFonts)
    void fonts?.ready.then(onFonts)
    return () => {
      observer.disconnect()
      fonts?.removeEventListener('loadingdone', onFonts)
    }
  }, [])
  useLayoutEffect(() => {
    const el = rowRef.current
    if (el && fit < 3 && el.scrollWidth > el.clientWidth + 1) {
      setStep({ key, fit: NEXT_FIT[fit] })
    }
  }, [fit, key])
  return { rowRef, fit }
}

export function HeaderActionFitProvider(p: { fit: HeaderActionFit; children: React.ReactNode }) {
  return <FitContext.Provider value={p.fit}>{p.children}</FitContext.Provider>
}

/** A header action's icon and label at the row's current fit; icon only keeps the label for readers. */
export function FitLabel(p: { icon: React.ReactNode; label: string; short?: string }) {
  const fit = useContext(FitContext)
  if (fit >= 3) {
    return (
      <>
        {p.icon}
        <span className="sr-only">{p.label}</span>
      </>
    )
  }
  return (
    <>
      {fit < 2 && p.icon}
      <span>{fit >= 1 && p.short ? p.short : p.label}</span>
    </>
  )
}

/** Names an icon-only header action on hover and focus. */
export function FitTooltip(p: { label: string; children: React.ReactElement }) {
  const fit = useContext(FitContext)
  if (fit < 3) {
    return p.children
  }
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>{p.children}</TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={4}>
          {p.label}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  )
}

/** Whether the header shows actions as icons only, for wrappers that build their own tooltip. */
export function useIconOnlyHeaderAction(): boolean {
  return useContext(FitContext) >= 3
}

/** A toolbar button that steps down with the header; icon only turns it into a 28px square. */
export function FitButton({
  label,
  short,
  icon,
  tooltip = true,
  ...rest
}: Omit<React.ComponentProps<typeof Button>, 'size' | 'children'> & {
  label: string
  short?: string
  icon: React.ReactNode
  /** Off when a wrapper already gives the button a tooltip. */
  tooltip?: boolean
}) {
  const iconOnly = useIconOnlyHeaderAction()
  const button = (
    <Button {...rest} size={iconOnly ? 'icon-toolbar' : 'toolbar'}>
      <FitLabel icon={icon} label={label} short={short} />
    </Button>
  )
  return tooltip ? <FitTooltip label={label}>{button}</FitTooltip> : button
}
