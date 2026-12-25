import React, { useCallback, useLayoutEffect, useState } from 'react'
import type { MotionPresetSpec, MotionTargetId } from '../../../../shared/motion/motion-presets'
import { usePrefersReducedMotion } from '@/hooks/theme/usePrefersReducedMotion'
import { MotionIndicatorEngine } from './motion-indicator-engine'
import { createHostMotionSwitchEffect } from './motion-host-effect'

export function MotionSwitchIndicator({
  targetId,
  activeKey,
  layoutKey,
  preset
}: {
  targetId: MotionTargetId
  activeKey: string
  layoutKey: string
  preset: MotionPresetSpec
}): React.JSX.Element {
  const reducedMotion = usePrefersReducedMotion()
  const [engine] = useState(
    () =>
      new MotionIndicatorEngine(
        {
          targetId,
          activeKey,
          preset,
          reducedMotion
        },
        createHostMotionSwitchEffect()
      )
  )

  useLayoutEffect(() => {
    engine.update({ targetId, activeKey, preset, reducedMotion })
  }, [activeKey, layoutKey, reducedMotion, engine, preset, targetId])

  useLayoutEffect(() => () => engine.destroy(), [engine])

  const setIndicatorNode = useCallback(
    (node: HTMLDivElement | null): (() => void) | undefined => engine.attach(node),
    [engine]
  )

  return (
    <div
      ref={setIndicatorNode}
      aria-hidden="true"
      data-motion-indicator=""
      className="pointer-events-none absolute top-0 left-0 size-0 origin-center rounded-md bg-pill-active-bg will-change-[transform,width,opacity] forced-colors:hidden"
    />
  )
}
