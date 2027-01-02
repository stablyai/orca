import { setFlagsFromString } from 'node:v8'
import { enableLinearRegexpFallback } from './linear-regexp-fallback'

/**
 * Main with its worker threads, the backend process and the compile cache generator all call this:
 * V8 rejects a cache made under other flags. Renderers keep V8's default, because recompiling
 * slows the first workspace switch after a break.
 */
export function setMainV8Flags(): void {
  enableLinearRegexpFallback()
  // V8 otherwise never frees baseline code, so main only grows with use.
  setFlagsFromString('--flush-baseline-code')
}
