import { useLayoutEffect, useRef } from 'react'
import { StyleSheet, View, type HostInstance } from 'react-native'
import { takeOverPageMotion } from '../../components/motion/page-motion.web'
import { SECOND_TAP_MS } from '../../components/motion/sheet-motion-values'
import { runStackMotion, type StackDrag } from '../../navigation/host-stack-motion.web'
import { readReduceMotion } from '../../platform/accessibility/use-reduced-motion.web'
import { stretchDoubleTap } from '../../platform/repeat-tap.web'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { BeforeChange } from './BeforeChange'
import { showSessionLook, takeSessionLook, type SessionLook } from './session-look.web'
import type { SessionStep, SessionStepStageProps } from './SessionStepStage'

export type { SessionStep, SessionStepStageProps } from './SessionStepStage'

type Leaving = { kind: SessionStep['kind']; look: SessionLook; release?: StackDrag }

// A step names the tab about to show; one refused must not slide that tab in when it is picked later.
const STEP_LIFE_MS = 1000

/**
 * The top bar and page as one screen: a link to another tab slides it in over a copy of the last
 * one, and Back slides that copy off, as the page stack does. Any other tab change stays instant.
 */
export function SessionStepStage({ tabId, step, children }: SessionStepStageProps) {
  const ground = useMobileColors().chatCanvas
  const screenRef = useRef<HostInstance>(null)
  const running = useRef<{ kind: SessionStep['kind']; end: () => void } | null>(null)
  useLayoutEffect(() => () => running.current?.end(), [])

  const onBefore = (from: string | null, to: string | null): Leaving | null => {
    const screen: unknown = screenRef.current
    if (from === to) {
      return null
    }
    const taken = step.current
    step.current = null
    if (!(screen instanceof HTMLElement)) {
      return null
    }
    const { width } = screen.getBoundingClientRect()
    const pushed = running.current?.kind === 'push'
    const progress = pushed ? new DOMMatrix(getComputedStyle(screen).transform).e / width : 0
    const { opacity } = getComputedStyle(screen)
    running.current?.end()
    if (!taken || taken.tabId !== to || Date.now() - taken.at > STEP_LIFE_MS) {
      return null
    }
    const look = takeSessionLook(screen)
    // With Reduce Motion it fades instead, and goes on from as much as had come in.
    look?.node.style.setProperty('opacity', opacity)
    // Back during the push starts from where the screen has got to.
    const release =
      taken.kind === 'pop' && progress > 0 ? { progress, velocity: 0, width } : undefined
    return look && { kind: taken.kind, look, release }
  }

  const onAfter = ({ kind, look, release }: Leaving) => {
    const screen: unknown = screenRef.current
    if (!(screen instanceof HTMLElement) || !screen.parentElement) {
      return
    }
    const push = kind === 'push'
    const last = document.createElement('div')
    Object.assign(last.style, {
      position: 'absolute',
      inset: '0',
      zIndex: push ? '-1' : '1',
      background: ground,
      pointerEvents: 'none'
    })
    screen.parentElement.append(last)
    showSessionLook(look, last)
    const end = () => {
      running.current = null
      stop()
      takeOverPageMotion(screen)
      last.remove()
    }
    const stop = runStackMotion({
      kind,
      moving: push ? screen : last,
      under: push ? last : screen,
      reducedMotion: readReduceMotion(),
      release,
      onSettled: end
    })
    running.current = { kind, end }
    stretchDoubleTap(SECOND_TAP_MS)
  }

  return (
    <View style={styles.stage}>
      <View ref={screenRef} style={[styles.screen, { backgroundColor: ground }]}>
        {children}
      </View>
      <BeforeChange value={tabId} onBefore={onBefore} onAfter={onAfter} />
    </View>
  )
}

const styles = StyleSheet.create({
  stage: { flex: 1, overflow: 'hidden' },
  screen: { flex: 1 }
})
