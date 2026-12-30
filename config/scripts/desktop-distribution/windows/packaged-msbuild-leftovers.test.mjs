import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { prunePackagedRuntimeNodeModules } from '../../../packaged-runtime-node-modules.cjs'

const PROCESS_TREE = 'node_modules/@vscode/windows-process-tree'
const ADDON_API_OBJ = `${PROCESS_TREE}/build/node_modules/node-addon-api/Release/obj/node_addon_api_except`
const LOADED_FILES = [
  `${PROCESS_TREE}/build/Release/windows_process_tree.node`,
  `${PROCESS_TREE}/lib/index.js`,
  `${PROCESS_TREE}/package.json`,
  'node_modules/node-pty/build/Release/conpty.node',
  'node_modules/node-pty/build/Release/conpty/OpenConsole.exe',
  'node_modules/node-pty/build/Release/conpty/conpty.dll'
]
const BUILD_LEFTOVERS = [
  `${ADDON_API_OBJ}/node_add.A031F06B.tlog/node_addon_api_except.lastbuildstate`,
  `${ADDON_API_OBJ}/node_addon_api_except.vcxproj.FileListAbsolute.txt`,
  `${PROCESS_TREE}/build/node_modules/node-addon-api/node_addon_api_except.vcxproj.filters`,
  `${PROCESS_TREE}/build/Release/obj/windows_process_tree/src/addon.nativecodeanalysis.sarif`,
  `${PROCESS_TREE}/build/tlog/windows_process_tree.lastbuildstate`,
  `${PROCESS_TREE}/build/binding.sln`
]

let resourcesDir
afterEach(() => rmSync(resourcesDir, { recursive: true, force: true }))

it('packages no MSBuild leftovers whose long paths block Windows updates', () => {
  resourcesDir = mkdtempSync(join(tmpdir(), 'orca-msbuild-leftovers-'))
  for (const file of [...LOADED_FILES, ...BUILD_LEFTOVERS]) {
    mkdirSync(dirname(join(resourcesDir, file)), { recursive: true })
    writeFileSync(join(resourcesDir, file), file.endsWith('package.json') ? '{}' : '')
  }

  prunePackagedRuntimeNodeModules(resourcesDir, 'win32', 'x64')

  const entries = readdirSync(resourcesDir, { recursive: true, withFileTypes: true })
  const pathOf = (entry) =>
    relative(resourcesDir, join(entry.parentPath, entry.name)).replaceAll('\\', '/')
  expect(
    entries
      .filter((entry) => entry.isFile())
      .map(pathOf)
      .sort()
  ).toEqual([...LOADED_FILES].sort())
  expect(entries.map(pathOf)).not.toContain(`${PROCESS_TREE}/build/node_modules`)
})
