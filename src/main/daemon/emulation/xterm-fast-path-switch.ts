declare const __ORCA_BUN_AOT__: boolean | undefined

/** `1` or `0` overrides the remote switch; a daemon inherits it from the process that starts it. */
const ORCA_XTERM_FAST_PATH_ENV = 'ORCA_XTERM_FAST_PATH'

const isBunAot = typeof __ORCA_BUN_AOT__ === 'boolean' && __ORCA_BUN_AOT__

let requested = false
let apply: ((on: boolean) => void) | null = null

/** What a Node process should use, whatever runs this one. */
export function isNodeXtermFastPathOn(): boolean {
  const override = process.env[ORCA_XTERM_FAST_PATH_ENV]
  return override === '1' || (override !== '0' && requested)
}

/** Bun AOT builds always use it: xterm's own path is too slow without a JIT. */
function isXtermFastPathOn(): boolean {
  return isBunAot || isNodeXtermFastPathOn()
}

/** Open terminals follow too, from their next output. */
export function setXtermFastPath(on: boolean): void {
  requested = on
  apply?.(isXtermFastPathOn())
}

/** For the module that loads xterm, which happens with the first terminal. */
export function bindXtermFastPath(applyToXterm: (on: boolean) => void): void {
  apply = applyToXterm
  applyToXterm(isXtermFastPathOn())
}
