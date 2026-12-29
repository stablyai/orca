import { noteWslDistroWoken } from './wsl-background-distro-gate'
import { resolveWslDefaultDistro } from './wsl-default-distro'

/** A run in the unnamed default distro, begun at `actStartedAt`, started it: note it once named. Returns the name. */
export async function noteWslDefaultDistroWoken(actStartedAt?: number): Promise<string | null> {
  const target = await resolveWslDefaultDistro()
  if (typeof target === 'string' && target) {
    noteWslDistroWoken(target, actStartedAt)
    return target
  }
  return null
}
