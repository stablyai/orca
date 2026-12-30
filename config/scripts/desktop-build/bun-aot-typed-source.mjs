/** Compiles workspace packages from TypeScript under the strict Node tsconfig with xterm decorator support so `--aot` keeps their types. */
export const BUN_AOT_TSCONFIG = 'config/tsconfig.bun-aot.json'
export const BUN_AOT_TYPED_SOURCE_ARGS = [
  '--conditions=orca-source',
  '--tsconfig-override',
  BUN_AOT_TSCONFIG
]
