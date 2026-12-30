import { normalizePosixUnderRoot } from './import-candidate-paths'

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

/** Resolves a `paths` target like tsc: `${configDir}` expands before the `*` capture is filled in, never inside it. */
export function expandTsconfigRuleTarget(
  ruleBase: string,
  ruleConfigDir: string,
  target: string,
  capture?: string
): string | null {
  // Functional replacer prevents `$&` / `$$` expansion in Remix/SvelteKit `$id` routes.
  const fill = (path: string): string =>
    capture === undefined ? path : path.replace('*', () => capture)
  const expanded = expandConfigDirPrefix(target, ruleConfigDir)
  if (expanded === null) {
    return joinBaseAndTarget(ruleBase, fill(target))
  }
  // TypeScript normalizes the template before substituting a capture that may itself end in a slash.
  const template = normalizePosixUnderRoot(expanded, { allowRoot: true })
  return template === null ? null : fill(template || '.')
}
