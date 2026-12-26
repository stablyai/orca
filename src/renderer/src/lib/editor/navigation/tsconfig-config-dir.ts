import { normalizePosixUnderRoot } from './import-candidate-paths'

/** Worktree-relative emit directories; null when one lies outside the worktree. */
export type TsconfigEmitDirs = {
  declarationDir?: string | null
  outDir?: string | null
  rootDir?: string | null
}

const CONFIG_DIR_TEMPLATE = '${configDir}'

/** Expands a leading TypeScript 5.5 `${configDir}` template like tsc (template -> `./`); null when absent. */
function expandConfigDirPrefix(path: string, configDirRel: string): string | null {
  return path.startsWith(CONFIG_DIR_TEMPLATE)
    ? joinBaseAndTarget(configDirRel, `./${path.slice(CONFIG_DIR_TEMPLATE.length)}`)
    : null
}

export function joinBaseAndTarget(baseUrl: string, target: string): string {
  return baseUrl ? `${baseUrl}/${target}` : target
}

/** Resolves `compilerOptions.baseUrl` to a worktree-relative dir; null when it escapes the worktree. */
export function resolveTsconfigBaseUrl(
  rawBaseUrl: string,
  configDirRel: string,
  templateConfigDirRel: string
): string | null {
  return normalizePosixUnderRoot(
    expandConfigDirPrefix(rawBaseUrl, templateConfigDirRel) ??
      joinBaseAndTarget(configDirRel, rawBaseUrl),
    { allowRoot: true }
  )
}

export function readTsconfigEmitDirs(
  compilerOptions: object,
  configDirRel: string,
  templateConfigDirRel: string
): TsconfigEmitDirs {
  const emitDirs: TsconfigEmitDirs = {}
  for (const option of ['declarationDir', 'outDir', 'rootDir'] as const) {
    const rawDir: unknown = Reflect.get(compilerOptions, option)
    if (typeof rawDir === 'string' && rawDir.trim().length > 0) {
      emitDirs[option] = resolveTsconfigBaseUrl(rawDir, configDirRel, templateConfigDirRel)
    }
  }
  return emitDirs
}

/** Resolves a `paths` target like tsc: `${configDir}` expands before the `*` capture is filled in, never inside it. */
export function resolveTsconfigRuleTarget(
  ruleBase: string,
  ruleConfigDir: string,
  target: string,
  capture?: string
): string | null {
  // Functional replacer prevents `$&` / `$$` expansion in Remix/SvelteKit `$id` routes.
  const fill = (path: string): string =>
    capture === undefined ? path : path.replace('*', () => capture)
  const expanded = expandConfigDirPrefix(target, ruleConfigDir)
  return normalizePosixUnderRoot(
    expanded === null ? joinBaseAndTarget(ruleBase, fill(target)) : fill(expanded)
  )
}
