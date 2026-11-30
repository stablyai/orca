import { appendRendererJsFlag, hasRendererJsFlag } from './renderer-js-flags'

const OPT_OUT_ENV_VAR = 'ORCA_V8_FLUSH_BASELINE_CODE'

// Why: V8 drops a cold function's bytecode but keeps its baseline machine code unless told otherwise, so JIT code
// grew with every feature used (about +36 MB over 40 min at 1,900 workspaces).
export function enableBaselineCodeFlushing(env: NodeJS.ProcessEnv = process.env): void {
  if (env[OPT_OUT_ENV_VAR] === '0') {
    return
  }
  // An explicit choice either way (--flush-baseline-code / --no-flush-baseline-code) wins.
  if (hasRendererJsFlag('flush-baseline-code')) {
    return
  }
  appendRendererJsFlag('--flush-baseline-code')
}
