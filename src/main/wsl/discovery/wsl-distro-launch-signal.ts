/**
 * Leaf signal for "Orca just ran wsl.exe in this distro", which starts a stopped one. Spawners low in
 * the import graph (the runner, the home probe) can't import the background gate without a cycle,
 * so they signal here and the gate turns it into its woken note.
 */
type LaunchListener = (distro: string, fromAct: boolean) => void

const listeners = new Set<LaunchListener>()

export function signalWslDistroLaunched(distro: string | null | undefined, fromAct = false): void {
  if (!distro?.trim()) {
    return
  }
  for (const listener of listeners) {
    listener(distro, fromAct)
  }
}

export function onWslDistroLaunchSignal(listener: LaunchListener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
