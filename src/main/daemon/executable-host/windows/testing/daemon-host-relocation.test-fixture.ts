import { cpSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export function buildInstallFixture(root: string): void {
  mkdirSync(root, { recursive: true })
  writeFileSync(join(root, 'Orca.exe'), 'exe-bytes')
  const processHostDir = join(root, 'resources', 'node_modules', '@orca', 'process-host')
  mkdirSync(join(processHostDir, 'dist'), { recursive: true })
  mkdirSync(join(processHostDir, 'src'), { recursive: true })
  writeFileSync(
    join(processHostDir, 'package.json'),
    JSON.stringify({
      name: '@orca/process-host',
      type: 'commonjs',
      exports: {
        '.': { default: './dist/run-process.js' },
        './spawn-observer': { default: './dist/spawn-observer.js' }
      }
    })
  )
  writeFileSync(
    join(processHostDir, 'dist', 'run-process.js'),
    'module.exports = require("./spawn-observer")'
  )
  writeFileSync(join(processHostDir, 'dist', 'spawn-observer.js'), 'module.exports = {}')
  writeFileSync(join(processHostDir, 'dist', 'run-process.d.ts'), 'export {}')
  writeFileSync(join(processHostDir, 'src', 'run-process.ts'), 'export {}')
  for (const name of ['icudtl.dat', 'snapshot_blob.bin', 'v8_context_snapshot.bin']) {
    writeFileSync(join(root, name), name)
  }
  writeFileSync(join(root, 'ffmpeg.dll'), 'dll')
  writeFileSync(join(root, 'libEGL.dll'), 'dll')
  const mainDir = join(root, 'resources', 'app.asar.unpacked', 'out', 'main')
  mkdirSync(join(mainDir, 'chunks'), { recursive: true })
  writeFileSync(join(mainDir, 'daemon-entry.js'), 'require("./chunks/a.js")')
  writeFileSync(join(mainDir, 'chunks', 'a.js'), 'module.exports = require("./b.js")')
  writeFileSync(join(mainDir, 'chunks', 'b.js'), 'module.exports = {}')
  writeFileSync(join(mainDir, 'chunks', 'unrelated.js'), 'unrelated-chunk')
  writeFileSync(join(root, 'resources', 'app.asar.unpacked', 'out', 'package.json'), '{}')
  const nativeDir = join(root, 'resources', 'node_modules', 'node-pty', 'build', 'Release')
  mkdirSync(nativeDir, { recursive: true })
  writeFileSync(join(nativeDir, 'conpty.node'), 'native')
  writeFileSync(join(nativeDir, 'conpty.pdb'), 'debug-symbols')
  mkdirSync(join(nativeDir, 'conpty'), { recursive: true })
  writeFileSync(join(nativeDir, 'conpty', 'conpty.dll'), 'conpty-dll')
  // Seed both packaged Windows architectures so the copy filter must select the host prebuild.
  const prebuildsRoot = join(root, 'resources', 'node_modules', 'node-pty', 'prebuilds')
  for (const arch of ['win32-x64', 'win32-arm64']) {
    mkdirSync(join(prebuildsRoot, arch), { recursive: true })
    writeFileSync(join(prebuildsRoot, arch, 'pty.node'), `${arch}-prebuild`)
  }
  const registryDir = join(root, 'resources', 'node_modules', '@orca', 'windows-registry')
  mkdirSync(join(registryDir, 'build', 'Release', 'obj'), { recursive: true })
  const actualRegistryDir = join(import.meta.dirname, '../../../../../../native/windows-registry')
  for (const name of ['package.json', 'index.js']) {
    cpSync(join(actualRegistryDir, name), join(registryDir, name))
  }
  writeFileSync(join(registryDir, 'build', 'Release', 'orca_windows_registry.node'), 'native')
  writeFileSync(join(registryDir, 'build', 'Release', 'orca_windows_registry.pdb'), 'symbols')
  writeFileSync(join(registryDir, 'build', 'Release', 'obj', 'addon.obj'), 'intermediate')
  const powerDir = join(root, 'resources', 'node_modules', '@orca', 'windows-power')
  mkdirSync(join(powerDir, 'build', 'Release', 'obj'), { recursive: true })
  const actualPowerDir = join(import.meta.dirname, '../../../../../../native/windows-power')
  for (const name of ['package.json', 'index.js']) {
    cpSync(join(actualPowerDir, name), join(powerDir, name))
  }
  writeFileSync(join(powerDir, 'build', 'Release', 'orca_windows_power.node'), 'native')
  writeFileSync(join(powerDir, 'build', 'Release', 'orca_windows_power.pdb'), 'symbols')
  writeFileSync(join(powerDir, 'build', 'Release', 'obj', 'addon.obj'), 'intermediate')
  const processTreeDir = join(root, 'resources', 'node_modules', '@vscode', 'windows-process-tree')
  mkdirSync(join(processTreeDir, 'build', 'Release'), { recursive: true })
  mkdirSync(join(processTreeDir, 'lib'), { recursive: true })
  mkdirSync(join(processTreeDir, 'src'), { recursive: true })
  writeFileSync(join(processTreeDir, 'package.json'), '{"main":"lib/index.js"}')
  writeFileSync(join(processTreeDir, 'lib', 'index.js'), 'module.exports = {}')
  writeFileSync(
    join(processTreeDir, 'build', 'Release', 'windows_process_tree.node'),
    'process-tree-native'
  )
  writeFileSync(join(processTreeDir, 'build', 'Release', 'windows_process_tree.pdb'), 'symbols')
  writeFileSync(join(processTreeDir, 'src', 'process.cc'), 'source')
  writeFileSync(join(processTreeDir, 'lib', 'promises.js'), 'require("./index")')
  mkdirSync(join(processTreeDir, 'build', 'Release', 'obj'), { recursive: true })
  writeFileSync(join(processTreeDir, 'build', 'Release', 'obj', 'addon.obj'), 'intermediate')
  mkdirSync(join(root, 'resources', 'bin'), { recursive: true })
  writeFileSync(join(root, 'resources', 'bin', 'orca-terminal-host.exe'), 'rust-pty-host-exe')
}
