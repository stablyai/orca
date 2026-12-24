import { useEffect, useRef, useState } from 'react'
import type { StructuredSessionRunningCommand } from '../../../../../../shared/agent-session/view/structured-session-foreground-commands'

const SHOW_DELAY_MS = 1_000
const GRACE_MS = 600
const NONE: readonly StructuredSessionRunningCommand[] = []

/** The main agent's commands the worker island lists. They show once one has run a second, so quick
 *  calls never flash the pill; while shown, new ones join at once, and the last ones stay a moment
 *  after they settle so a chain of commands keeps one pill. The turn's end clears them at once, as
 *  does a move to the background, whose own row takes over. */
export function useForegroundCommandPresence(
  commands: readonly StructuredSessionRunningCommand[],
  {
    live,
    visible,
    movedToBackground
  }: { live: boolean; visible: boolean; movedToBackground: (id: string) => boolean }
): readonly StructuredSessionRunningCommand[] {
  // Equal lists keep one identity, so a command's streaming output does not redraw the island.
  const key = commands.map((command) => `${command.id}\0${command.title}`).join('\n')
  const [last, setLast] = useState({ key: '', commands: NONE })
  if (commands.length && key !== last.key) {
    setLast({ key, commands })
  }
  const [shown, setShown] = useState(false)
  const running = commands.length > 0
  if (shown && !(live && (visible || running))) {
    setShown(false)
  }
  const firstSeen = useRef(new Map<string, number>())
  useEffect(() => {
    const seen = firstSeen.current
    const now = Date.now()
    for (const id of seen.keys()) {
      if (!live || !commands.some((command) => command.id === id)) {
        seen.delete(id)
      }
    }
    for (const command of commands) {
      if (!seen.has(command.id)) {
        seen.set(command.id, now)
      }
    }
    if (!live || !visible || shown === running) {
      return
    }
    const wait = shown ? GRACE_MS : Math.min(...seen.values()) + SHOW_DELAY_MS - now
    const timer = setTimeout(() => setShown(!shown), Math.max(0, wait))
    return () => clearTimeout(timer)
  }, [commands, running, live, visible, shown])
  if (!live || !shown) {
    return NONE
  }
  const lingering = running
    ? last.commands
    : last.commands.filter((command) => !movedToBackground(command.id))
  return lingering.length === last.commands.length ? last.commands : lingering
}
