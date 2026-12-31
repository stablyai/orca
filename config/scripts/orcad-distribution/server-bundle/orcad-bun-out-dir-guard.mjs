import { existsSync, realpathSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

function canonicalOrResolved(targetPath) {
  let current = resolve(targetPath)
  const missingSegments = []
  while (!existsSync(current)) {
    const parent = dirname(current)
    if (parent === current) {
      break
    }
    missingSegments.unshift(basename(current))
    current = parent
  }
  try {
    const canonicalBase = realpathSync(current)
    return missingSegments.length > 0 ? join(canonicalBase, ...missingSegments) : canonicalBase
  } catch {
    return resolve(targetPath)
  }
}

function isStrictSubpath(parentDir, childDir) {
  const rel = relative(parentDir, childDir)
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

/**
 * Guard recursive deletion of `--out` / `--out-dir` so build scripts cannot wipe `/`, `$HOME`,
 * the repo root, or arbitrary unrelated directories.
 */
export function assertSafeOrcadBunOutDir(
  outDir,
  { root, tmpDir = tmpdir(), homeDir = homedir(), runnerTemp = '', allowUnsafe = false }
) {
  const resolved = canonicalOrResolved(outDir)
  const resolvedRoot = canonicalOrResolved(root)
  const resolvedHome = homeDir ? canonicalOrResolved(homeDir) : null
  const resolvedOutBase = canonicalOrResolved(join(resolvedRoot, 'out'))
  const resolvedTmp = canonicalOrResolved(tmpDir)
  const resolvedRunnerTemp = runnerTemp ? canonicalOrResolved(runnerTemp) : null

  if (dirname(resolved) === resolved) {
    throw new Error(
      `[build-orcad-bun] Refusing to remove filesystem root as --out-dir: ${resolved}`
    )
  }
  if (resolved === resolvedRoot) {
    throw new Error(
      `[build-orcad-bun] Refusing to remove repository root as --out-dir: ${resolved}`
    )
  }
  if (resolvedHome && resolved === resolvedHome) {
    throw new Error(`[build-orcad-bun] Refusing to remove home directory as --out-dir: ${resolved}`)
  }
  // A checkout or home under tmpdir/RUNNER_TEMP must not be swept up by an allowed-root match.
  for (const protectedDir of [resolvedRoot, resolvedHome]) {
    if (protectedDir && isStrictSubpath(resolved, protectedDir)) {
      throw new Error(
        `[build-orcad-bun] Refusing to remove --out-dir that contains ${protectedDir}: ${resolved}`
      )
    }
  }
  if (
    resolved === resolvedOutBase ||
    resolved === resolvedTmp ||
    (resolvedRunnerTemp && resolved === resolvedRunnerTemp)
  ) {
    throw new Error(
      `[build-orcad-bun] Refusing to remove base directory as --out-dir: ${resolved} (pass a dedicated subdirectory)`
    )
  }

  const inAllowedRoot =
    isStrictSubpath(resolvedOutBase, resolved) ||
    isStrictSubpath(resolvedTmp, resolved) ||
    Boolean(resolvedRunnerTemp && isStrictSubpath(resolvedRunnerTemp, resolved))
  const hasBuildMarker =
    existsSync(join(resolved, '.build-hash')) || existsSync(join(resolved, '.server-target'))

  if (!inAllowedRoot && !hasBuildMarker && !allowUnsafe) {
    throw new Error(
      `[build-orcad-bun] Refusing to recursively delete --out-dir outside ${resolvedOutBase} or ${resolvedTmp}: ${resolved}. ` +
        'Pass a subdirectory under out/ or tmpdir, or set --allow-unsafe-out-dir / ORCAD_BUN_ALLOW_UNSAFE_OUT_DIR=1.'
    )
  }
}
