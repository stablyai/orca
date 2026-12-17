import type { editor } from 'monaco-editor'
import { resolveModelNavContext } from '@/lib/editor/navigation/monaco-navigation-context'
import { joinWorktreePath } from '@/lib/editor/navigation/import-candidate-paths'
import { resolveScriptPackageManager } from '../../../../../shared/package-json/package-json-script-command'
import type { PackageManagerName } from '../../../../../shared/workspace-setup/setup-script-package-manager-suggestion'

export type PackageJsonScriptRunTarget = {
  worktreeId: string
  packageDir: string
  /** From lockfiles and parent packages; this file's own `packageManager` field is read from the editor. */
  fallbackPackageManager: PackageManagerName
}

/** Where a package.json's scripts run and with which manager, read through the file's own host. */
export async function resolvePackageJsonScriptRunTarget(
  model: editor.ITextModel
): Promise<PackageJsonScriptRunTarget | null> {
  const context = resolveModelNavContext(model)
  if (!context) {
    return null
  }
  const { worktreeId, worktreePath, relativePath, host } = context
  const dirSegments = relativePath
    .split(/[\\/]+/)
    .filter(Boolean)
    .slice(0, -1)
  const dirs: string[] = []
  for (let depth = dirSegments.length; depth >= 0; depth--) {
    const rel = dirSegments.slice(0, depth).join('/')
    dirs.push(rel ? joinWorktreePath(worktreePath, rel) : worktreePath)
  }

  const fallbackPackageManager = await resolveScriptPackageManager(dirs, {
    readFile: async (dir, fileName) => {
      if (dir === dirs[0] && fileName === 'package.json') {
        return null
      }
      const result = await host.readFile(joinWorktreePath(dir, fileName)).catch(() => null)
      return result && !result.isBinary ? result.content : null
    },
    fileExists: async (dir, fileName) => {
      const [exists] = await host.pathsExist([joinWorktreePath(dir, fileName)]).catch(() => [false])
      return exists === true
    }
  })
  return { worktreeId, packageDir: dirs[0], fallbackPackageManager }
}
