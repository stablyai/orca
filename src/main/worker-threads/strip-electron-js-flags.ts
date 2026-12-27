/**
 * Electron `utilityProcess.fork()` forwards `--js-flags=...` into `process.execArgv`,
 * but Node / `ELECTRON_RUN_AS_NODE` grandchildren reject `--js-flags` with exit code 9.
 * Strip it in place at utility-process startup so inheriting `fork()` calls never fail.
 */
export function stripElectronJsFlagsFromExecArgv(argv: string[] = process.execArgv): void {
  for (let i = argv.length - 1; i >= 0; i--) {
    const arg = argv[i]
    if (arg === '--js-flags') {
      argv.splice(i, i + 1 < argv.length ? 2 : 1)
    } else if (arg?.startsWith('--js-flags=')) {
      argv.splice(i, 1)
    }
  }
}
