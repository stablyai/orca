import { noteWslDistroWoken } from './wsl-background-distro-gate'
import { resolveWslDefaultDistro } from './wsl-default-distro'

/** A run in the unnamed default distro started it: note it woken once Orca can name it. */
export async function noteWslDefaultDistroWoken(): Promise<void> {
  const target = await resolveWslDefaultDistro()
  if (typeof target === 'string' && target) {
    noteWslDistroWoken(target)
  }
}
