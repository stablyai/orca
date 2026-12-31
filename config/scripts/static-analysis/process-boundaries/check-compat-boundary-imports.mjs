import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { collectProcessHostSources } from './check-process-host-imports.mjs'
import { collectModuleSpecifiers } from '../module-requests/static-module-specifiers.mjs'
import { sourceImportPath } from '../../workspace/source-imports/source-import-path.mjs'
import { isTestOnlySourcePath } from './test-only-source-path.mjs'

// Legacy folders are reachable only through listed entrypoints/importers, keeping removal confined to those boundaries.
export const COMPAT_FOLDERS = [
  {
    folder: 'src/shared/workspace-layout/old-client',
    entries: [
      'old-client-method-translation',
      'old-client-session-tab-rows',
      'old-client-session-tabs-projection'
    ],
    importers: [
      'src/main/runtime/session-tabs/layout/main-layout-session-tab-move.ts',
      'src/main/runtime/terminal/launch/mobile-terminal-chat-fork-create.ts',
      'src/main/runtime/terminal/surface/terminal-surface-index.ts'
    ]
  },
  {
    folder: 'src/main/remote-layout-snapshot',
    entries: ['remote-layout-snapshot-persistence', 'remote-layout-snapshot-recorder'],
    importers: [
      'src/main/ipc/runtime-environments/subscriptions/runtime-environment-subscription-handlers.ts',
      'src/main/runtime/environments/catalog/runtime-environment-removal-cleanup.ts',
      'src/main/persistence/loading-store/store-parts.ts'
    ]
  }
]

export function compatSourceFilter(folders = COMPAT_FOLDERS) {
  const folderNames = folders.map(({ folder }) => path.posix.basename(folder))
  // Escapes can hide a folder name; relative imports can inherit it from the file path.
  return (file, contents) =>
    /\\[ux]/.test(contents) ||
    folderNames.some((name) => contents.includes(name) || file.includes(name))
}

export function assessCompatBoundaryImports(
  sources,
  folders = COMPAT_FOLDERS,
  specifiersFor = collectModuleSpecifiers
) {
  const violations = []
  const relevant = compatSourceFilter(folders)
  for (const [file, contents] of sources) {
    if (!relevant(file, contents)) {
      continue
    }
    for (const specifier of specifiersFor(file, contents)) {
      const target = sourceImportPath(file, specifier.replaceAll('\\', '/'))?.replace(
        /\.[cm]?[jt]sx?$/,
        ''
      )
      const compat = folders.find(
        ({ folder }) => target === folder || target?.startsWith(`${folder}/`)
      )
      if (!compat || file.startsWith(`${compat.folder}/`)) {
        continue
      }
      if (!compat.entries.some((entry) => target === `${compat.folder}/${entry}`)) {
        violations.push(
          `${file}: import ${compat.folder} through ${compat.entries.join(', ')}, not ${specifier}`
        )
      } else if (!compat.importers.includes(file) && !isTestOnlySourcePath(file)) {
        violations.push(
          `${file}: only ${compat.importers.join(', ') || 'no file'} may import ${compat.folder}`
        )
      }
    }
  }
  return violations.sort()
}

export function main(root, sharedSources, specifiersFor = collectModuleSpecifiers) {
  const violations = assessCompatBoundaryImports(
    sharedSources ?? collectProcessHostSources(root, compatSourceFilter()),
    COMPAT_FOLDERS,
    specifiersFor
  )
  if (violations.length > 0) {
    console.error(`[compat-boundary-imports]\n${violations.join('\n')}`)
    return 1
  }
  console.log(`[compat-boundary-imports] ok; ${COMPAT_FOLDERS.length} compatibility folders`)
  return 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = main()
}
