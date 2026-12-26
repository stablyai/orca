import { copyFileSync, existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { runProcessSync } from '@orca/process-host'
import { ORCAD_WINDOWS_REGISTRY_FILENAME } from '../../../../src/shared/remote-runtime/orcad-distribution/orcad-artifacts.ts'
import { windowsRegistryAddonOutput } from '../../native-build/windows/build-windows-registry-addon.mjs'

const { PE_MACHINE, describePeMachine, readPeMachine } = createRequire(import.meta.url)(
  '../../native-build/windows/windows-pe-machine.cjs'
)

// Required: without it every registry read in orcad fails (WSL install check, managed policy, PATH).
export function stageOrcadWindowsRegistry(
  root,
  outputDir,
  target,
  host = { platform: process.platform },
  compile = compileOrcadWindowsRegistry
) {
  if (!target.startsWith('win32-')) {
    return
  }
  const arch = target.slice('win32-'.length)
  const source = windowsRegistryAddonOutput(root, arch)
  if (!existsSync(source)) {
    if (host.platform !== 'win32') {
      throw new Error(
        `Orcad ${target} requires the Windows registry addon. On Windows, run: ` +
          `node config/scripts/native-build/windows/build-windows-registry-addon.mjs --arch=${arch}`
      )
    }
    compile(root, arch)
  }
  const machine = readPeMachine(source)
  if (machine !== PE_MACHINE[arch]) {
    throw new Error(`Orcad ${target} Windows registry addon has ${describePeMachine(machine)}`)
  }
  copyFileSync(source, join(outputDir, ORCAD_WINDOWS_REGISTRY_FILENAME))
}

function compileOrcadWindowsRegistry(root, arch, run = runProcessSync) {
  const result = run({
    program: process.execPath,
    args: [
      join(root, 'config/scripts/native-build/windows/build-windows-registry-addon.mjs'),
      `--arch=${arch}`
    ],
    cwd: root,
    stdio: 'inherit',
    timeoutMs: null
  })
  if (result.code !== 0) {
    throw new Error(`Windows registry addon build for ${arch} failed with exit ${result.code}`)
  }
}
