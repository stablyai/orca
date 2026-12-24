import { release } from 'node:os'

/** Asked of the kernel, whose name a user cannot change as they can the WSL variables. */
export function runsOnWslKernel(): boolean {
  return /microsoft|wsl/i.test(release())
}
