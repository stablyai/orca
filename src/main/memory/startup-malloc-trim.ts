import { isSwapped, trimMalloc } from './idle-malloc-trim'

/**
 * Compiling the server bundle leaves up to ~180 MB free in glibc. Call it before clients can connect.
 * Electron and Bun bring their own allocators.
 */
export function trimMallocDuringStartup(): void {
  if (process.platform === 'linux' && !process.versions.electron && !process.versions.bun) {
    void isSwapped().then((swapped) => swapped || trimMalloc())
  }
}
