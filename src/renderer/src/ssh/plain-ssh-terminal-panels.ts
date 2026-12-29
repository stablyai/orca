// Keep one plain SSH window per host outside store/session; never persist, restore or sync it.
import { useSyncExternalStore } from 'react'
import { createListenerSet } from '../../../shared/collections/listener-set'

export type PlainSshPanel = { targetId: string; label: string; minimized: boolean }

let panels: readonly PlainSshPanel[] = []
const listeners = createListenerSet()

function publish(next: readonly PlainSshPanel[]): void {
  panels = next
  listeners.notify()
}

/** Shows the host's window, opening it if needed; only one is expanded at a time. */
export function showPlainSshPanel(targetId: string, label: string): void {
  const rest = panels
    .filter((panel) => panel.targetId !== targetId)
    .map((panel) => (panel.minimized ? panel : { ...panel, minimized: true }))
  const current = panels.find((panel) => panel.targetId === targetId)
  publish([...rest, { targetId, label: current?.label ?? label, minimized: false }])
}

export function minimizePlainSshPanel(targetId: string): void {
  publish(
    panels.map((panel) => (panel.targetId === targetId ? { ...panel, minimized: true } : panel))
  )
}

export function removePlainSshPanel(targetId: string): void {
  publish(panels.filter((panel) => panel.targetId !== targetId))
}

export function usePlainSshPanels(): readonly PlainSshPanel[] {
  return useSyncExternalStore(listeners.subscribe, () => panels)
}
