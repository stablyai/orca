import { join } from 'node:path'
import { BUN_AOT_UNSHIPPED_MODULES } from '../../desktop-build/bun-aot-compile.mjs'
import { BUN_AOT_TSCONFIG } from '../../desktop-build/bun-aot-typed-source.mjs'
import { ORCAD_PRODUCTION_DEFINES } from './orcad-entry-build.mjs'

const ORCAD_BUN_ENTRY_POINT = 'config/scripts/orcad-distribution/server-bundle/orcad-bun-entry.ts'

/** `Bun.build` settings for the standalone `orcad` binary; both the shipped build and `--record-order` use them. */
export function orcadBunBuildConfig({
  root,
  outfile,
  cliVersion,
  enableAot,
  allowAotCodeFromDisk,
  keepFunctionSource,
  enableTrim,
  target
}) {
  return {
    entrypoints: [join(root, ORCAD_BUN_ENTRY_POINT)],
    minify: true,
    define: {
      __ORCA_CLI_VERSION__: JSON.stringify(cliVersion),
      __ORCA_BUN_AOT__: String(enableAot),
      __ORCA_ORCAD_STANDALONE__: 'true',
      // Bun aliases import.meta.env to process.env, so an undefined MODE would follow the host's environment.
      ...ORCAD_PRODUCTION_DEFINES
    },
    ...(enableAot
      ? {
          conditions: ['orca-source'],
          tsconfig: BUN_AOT_TSCONFIG,
          missingModules: BUN_AOT_UNSHIPPED_MODULES
        }
      : { external: BUN_AOT_UNSHIPPED_MODULES }),
    compile: {
      outfile,
      autoloadDotenv: false,
      autoloadBunfig: false,
      ...(enableAot
        ? {
            aot: true,
            aotAllowCodeFromDisk: allowAotCodeFromDisk,
            functionSource: keepFunctionSource,
            ...(enableTrim ? { trim: true } : {})
          }
        : {}),
      ...(target ? { target } : {})
    }
  }
}
