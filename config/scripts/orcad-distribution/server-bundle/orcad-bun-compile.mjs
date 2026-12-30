// Bun AOT and cross-compile build helpers for the standalone `orcad` binary.
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import {
  BUN_AOT_UNSHIPPED_EXTERNALS,
  runBunAotBuild
} from '../../desktop-build/bun-aot-compile.mjs'
import { BUN_AOT_TSCONFIG } from '../../desktop-build/bun-aot-typed-source.mjs'
import { ORCAD_EXTERNAL_MODULES, ORCAD_PRODUCTION_DEFINES } from './orcad-entry-build.mjs'

export const ORCAD_BUN_ENTRY_POINT =
  'config/scripts/orcad-distribution/server-bundle/orcad-bun-entry.ts'

export function createOrcadAotBuildConfig({
  root,
  rootPackageVersion,
  outfile,
  allowAotCodeFromDisk,
  enableTrim,
  keepFunctionSource,
  explainKind,
  recordOrder = false,
  aotOrder = null
}) {
  return {
    entrypoints: [join(root, ORCAD_BUN_ENTRY_POINT)],
    minify: true,
    conditions: ['orca-source'],
    tsconfig: BUN_AOT_TSCONFIG,
    stubUnshippedExternals: BUN_AOT_UNSHIPPED_EXTERNALS,
    define: {
      __ORCA_CLI_VERSION__: JSON.stringify(rootPackageVersion),
      __ORCA_BUN_AOT__: 'true',
      __ORCA_ORCAD_STANDALONE__: 'true',
      // Bun aliases import.meta.env to process.env, so an undefined MODE would follow the host's environment.
      ...ORCAD_PRODUCTION_DEFINES
    },
    compile: {
      outfile,
      aot: true,
      ...(allowAotCodeFromDisk ? { aotAllowCodeFromDisk: true } : {}),
      ...(recordOrder ? { aotRecordOrder: true } : {}),
      ...(aotOrder ? { aotOrder } : {}),
      ...(enableTrim ? { trim: true } : {}),
      ...(!keepFunctionSource ? { functionSource: false } : {}),
      ...(explainKind ? { explain: [explainKind] } : {}),
      autoloadDotenv: false,
      autoloadBunfig: false
    }
  }
}

export function compileOrcadBunBinary({
  bunExecutable,
  root,
  rootPackageVersion,
  outfile,
  enableAot,
  allowAotCodeFromDisk,
  enableTrim,
  keepFunctionSource,
  explainKind,
  effectiveBunTarget,
  recordOrder = false,
  aotOrder = null
}) {
  if (enableAot) {
    return runBunAotBuild(
      bunExecutable,
      createOrcadAotBuildConfig({
        root,
        rootPackageVersion,
        outfile,
        allowAotCodeFromDisk,
        enableTrim,
        keepFunctionSource,
        explainKind,
        recordOrder,
        aotOrder
      }),
      root
    )
  }
  const bunExternalModules = [...ORCAD_EXTERNAL_MODULES, 'cpu-features']
  const bunArgs = [
    'build',
    join(root, ORCAD_BUN_ENTRY_POINT),
    '--compile',
    '--minify',
    '--no-compile-autoload-dotenv',
    '--no-compile-autoload-bunfig',
    '--define',
    `__ORCA_CLI_VERSION__=${JSON.stringify(rootPackageVersion)}`,
    '--define',
    '__ORCA_BUN_AOT__=false',
    '--define',
    '__ORCA_ORCAD_STANDALONE__=true',
    // Bun aliases import.meta.env to process.env, so an undefined MODE would follow the host's environment.
    ...Object.entries(ORCAD_PRODUCTION_DEFINES).flatMap(([name, value]) => [
      '--define',
      `${name}=${value}`
    ]),
    ...(effectiveBunTarget ? [`--target=${effectiveBunTarget}`] : []),
    ...bunExternalModules.flatMap((mod) => ['--external', mod]),
    '--outfile',
    outfile
  ]
  return spawnSync(bunExecutable, bunArgs, { cwd: root, stdio: 'inherit' })
}
