import { useEffect, useEffectEvent, useState } from 'react'
import { dispatchWorkspaceTabCommand } from '@/lib/workspace/tabs/workspace-tab-commands'
import { isModalBackdropShown } from '@/lib/overlay-interaction/visible-overlay'
import {
  getGamepadTerminal,
  isAgentAtRest,
  pressTerminalKey,
  scrollTerminal,
  scrollTerminalToEnd,
  type GamepadKey,
  type GamepadTerminal
} from './gamepad-terminal-input'
import { BUTTON, createGamepadButtons, type GamepadButtons } from './gamepad-buttons'
import {
  createGamepadOverlay,
  ESCAPE_HOLD_MS,
  type GamepadOverlay,
  type OverlayTarget
} from './gamepad-overlay'
import { wheelCommandAt } from './gamepad-wheel-sectors'
import { findStandardGamepad, vibrateGamepad } from './standard-gamepad'

const ARROWS: readonly (readonly [number, GamepadKey])[] = [
  [BUTTON.up, 'ArrowUp'],
  [BUTTON.down, 'ArrowDown'],
  [BUTTON.left, 'ArrowLeft'],
  [BUTTON.right, 'ArrowRight']
]
const FLICK_OUT = 0.6
const FLICK_BACK = 0.3
const SCROLL_DEAD_ZONE = 0.15
const SCROLL_NOTCHES_PER_MS = 0.03
const ARROW_REPEAT_MS = 90
const SWITCH_REPEAT_MS = 220

function leftTilt({ axes: [x = 0, y = 0] }: Gamepad): number {
  return Math.hypot(x, y)
}

type Navigation = {
  stepWorkspace: (direction: 'up' | 'down', isRepeat: boolean) => void
  openCall: () => void
}

/** Moves between workspaces, tabs and calling agents; works wherever the person is. */
function navigate(
  { fires, pressed }: GamepadButtons,
  now: number,
  { stepWorkspace, openCall }: Navigation
): boolean {
  for (const [button, direction] of [
    [BUTTON.leftTrigger, 'up'],
    [BUTTON.rightTrigger, 'down']
  ] as const) {
    if (fires(button, now, SWITCH_REPEAT_MS)) {
      stepWorkspace(direction, !pressed(button))
      return true
    }
  }
  for (const [button, direction] of [
    [BUTTON.leftBumper, -1],
    [BUTTON.rightBumper, 1]
  ] as const) {
    if (fires(button, now, SWITCH_REPEAT_MS)) {
      dispatchWorkspaceTabCommand({ type: 'switch', direction, scope: 'terminal' })
      return true
    }
  }
  if (pressed(BUTTON.y)) {
    openCall()
    return true
  }
  return false
}

function useGamepadConnected(): boolean {
  const [connected, setConnected] = useState(() => findStandardGamepad() !== null)
  useEffect(() => {
    const update = (): void => setConnected(findStandardGamepad() !== null)
    window.addEventListener('gamepadconnected', update)
    window.addEventListener('gamepaddisconnected', update)
    return () => {
      window.removeEventListener('gamepadconnected', update)
      window.removeEventListener('gamepaddisconnected', update)
    }
  }, [])
  return connected
}

export function useGamepadLoop({
  slotCount,
  onStepWorkspace,
  onOpenCall,
  onAddCommand,
  onSend
}: {
  slotCount: number
  onStepWorkspace: (direction: 'up' | 'down', isRepeat: boolean) => void
  onOpenCall: () => void
  onAddCommand: () => void
  onSend: (slot: number, terminal: GamepadTerminal) => void
}): GamepadOverlay | null {
  const connected = useGamepadConnected()
  const [overlay, setOverlay] = useState<GamepadOverlay | null>(null)
  const readSlotCount = useEffectEvent(() => slotCount)
  const send = useEffectEvent(onSend)
  const stepWorkspace = useEffectEvent(onStepWorkspace)
  const openCall = useEffectEvent(onOpenCall)
  const addCommand = useEffectEvent(onAddCommand)

  useEffect(() => {
    if (!connected) {
      return
    }
    const view = createGamepadOverlay(setOverlay)
    const buttons = createGamepadButtons()
    const { held, pressed, fires } = buttons
    let escapeAt: number | null = null
    let scrollDue = 0
    let lastFrameAt = performance.now()
    let frameId = 0

    const reset = (now: number): void => {
      escapeAt = null
      view.close('dismissed', now)
    }

    const choose = (
      pad: Gamepad,
      { terminal, box }: OverlayTarget,
      slot: number | null,
      now: number
    ): void => {
      const slotCount = readSlotCount()
      if (pressed(BUTTON.b)) {
        view.close('dismissed', now)
        return
      }
      if (pressed(BUTTON.a) && slotCount === 0) {
        view.close('dismissed', now)
        addCommand()
        return
      }
      if (pressed(BUTTON.a) && slot !== null) {
        send(slot, terminal)
        view.close('sent', now)
        return
      }
      const [x = 0, y = 0] = pad.axes
      const tilt = leftTilt(pad)
      if (tilt > FLICK_OUT) {
        // Only B drops a choice, so an empty direction keeps it.
        const aimed = wheelCommandAt(x, y, slotCount, slot) ?? slot
        if (aimed !== slot || view.open()?.kind === 'loaded') {
          view.show({ kind: 'choosing', slot: aimed, terminal, box })
        }
        if (aimed !== slot) {
          vibrateGamepad('picked')
        }
      } else if (slot !== null) {
        if (tilt < FLICK_BACK) {
          view.show({ kind: 'loaded', slot, terminal, box })
          vibrateGamepad('loaded')
        }
      } else if (!held(BUTTON.x) && slotCount > 0) {
        view.close('dismissed', now)
      }
    }

    const pressEscape = (terminal: GamepadTerminal, now: number): void => {
      if (isAgentAtRest(terminal)) {
        pressTerminalKey(terminal, 'Escape')
      } else {
        escapeAt = now + ESCAPE_HOLD_MS
        view.show({ kind: 'hold-escape', terminal, box: terminal.leaf.getBoundingClientRect() })
      }
    }

    const holdEscape = (terminal: GamepadTerminal, now: number): void => {
      if (escapeAt === null || (held(BUTTON.b) && now < escapeAt)) {
        return
      }
      if (held(BUTTON.b)) {
        pressTerminalKey(terminal, 'Escape')
      }
      reset(now)
    }

    const scroll = (pad: Gamepad, terminal: GamepadTerminal, elapsed: number): void => {
      if (pressed(BUTTON.rightStick)) {
        scrollTerminalToEnd(terminal)
        return
      }
      const tilt = pad.axes[3] ?? 0
      scrollDue =
        Math.abs(tilt) > SCROLL_DEAD_ZONE
          ? scrollDue + tilt * Math.abs(tilt) * SCROLL_NOTCHES_PER_MS * elapsed
          : 0
      if (Math.abs(scrollDue) >= 1) {
        scrollTerminal(terminal, Math.sign(scrollDue))
        scrollDue = 0
      }
    }

    const driveTerminal = (
      pad: Gamepad,
      terminal: GamepadTerminal,
      now: number,
      elapsed: number
    ): void => {
      if (pressed(BUTTON.x)) {
        escapeAt = null
        const box = terminal.leaf.getBoundingClientRect()
        view.show({ kind: 'choosing', slot: null, terminal, box })
        return
      }
      const open = view.open()
      const loaded = open?.kind === 'loaded' ? open : null
      if (pressed(BUTTON.a)) {
        if (loaded) {
          send(loaded.slot, terminal)
          view.close('sent', now)
        } else {
          pressTerminalKey(terminal, 'Enter')
        }
      }
      if (pressed(BUTTON.b)) {
        if (loaded) {
          view.close('dismissed', now)
        } else {
          pressEscape(terminal, now)
        }
      }
      holdEscape(terminal, now)
      for (const [button, key] of ARROWS) {
        if (fires(button, now, ARROW_REPEAT_MS)) {
          pressTerminalKey(terminal, key)
        }
      }
      scroll(pad, terminal, elapsed)
    }

    const onFrame = (now: number): void => {
      frameId = requestAnimationFrame(onFrame)
      const elapsed = Math.min(now - lastFrameAt, 50)
      lastFrameAt = now
      view.tick(now)
      const pad = findStandardGamepad()
      buttons.read(pad)
      // Another app in front may be a game using this same controller.
      if (!pad || !document.hasFocus()) {
        buttons.stopRepeat()
        reset(now)
        return
      }
      const active = buttons.anyHeld() || pad.axes.some((axis) => Math.abs(axis) > SCROLL_DEAD_ZONE)
      const open = view.open()
      if (!active && !open) {
        return
      }
      if (isModalBackdropShown()) {
        buttons.stopRepeat()
        reset(now)
        return
      }
      if (navigate(buttons, now, { stepWorkspace, openCall })) {
        reset(now)
        return
      }
      const terminal = getGamepadTerminal()
      if (!terminal || (open && open.terminal.leafId !== terminal.leafId)) {
        reset(now)
        return
      }
      // A loaded command can still be swapped for another one with the stick alone.
      if (open?.kind === 'choosing' || (open?.kind === 'loaded' && leftTilt(pad) > FLICK_OUT)) {
        choose(pad, open, open.slot, now)
      } else {
        driveTerminal(pad, terminal, now, elapsed)
      }
    }
    frameId = requestAnimationFrame(onFrame)
    return () => {
      cancelAnimationFrame(frameId)
      setOverlay(null)
    }
  }, [connected])

  return overlay
}
