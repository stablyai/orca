import { existsSync } from 'node:fs'
import { join } from 'node:path'

/** A built native helper for a standalone server target, or null when none is on disk. */
export function findOrcadNativeHelper(
  crateName,
  filename,
  { root, serverTarget, buildTargetKey, targetArch, isHostTarget }
) {
  const explicitDir = process.env.ORCAD_RUST_BIN_DIR
  const prebuilds = join(root, 'out', 'orcad-prebuilds')
  const targetQualified = [
    ...(explicitDir
      ? [join(explicitDir, serverTarget, filename), join(explicitDir, buildTargetKey, filename)]
      : []),
    join(root, 'native', crateName, '.build', serverTarget, filename),
    join(root, 'native', crateName, '.build', buildTargetKey, filename),
    ...(crateName === 'provider-exec'
      ? [
          ...(serverTarget === 'linux-x64-glibc'
            ? [join(prebuilds, 'linux-x64-glibc217', 'provider-exec', filename)]
            : []),
          join(prebuilds, serverTarget, 'provider-exec', filename)
        ]
      : []),
    ...(crateName === 'journal-file-lock'
      ? [
          ...(serverTarget === 'linux-x64-glibc'
            ? [join(prebuilds, 'linux-x64-glibc217', filename)]
            : []),
          join(prebuilds, serverTarget, filename)
        ]
      : []),
    ...(crateName === 'worktree-cow-clone'
      ? [join(prebuilds, serverTarget, 'worktree-cow-clone', filename)]
      : [])
  ]
  // The clone helper's unqualified builds target the desktop's or this host's glibc, above the server floor.
  const hostFallbacks =
    isHostTarget && crateName !== 'worktree-cow-clone'
      ? [
          ...(explicitDir ? [join(explicitDir, filename)] : []),
          join(root, 'native', crateName, '.build', targetArch, filename),
          join(root, 'native', crateName, '.build', filename),
          join(root, 'native', crateName, 'target', 'release', filename),
          join(root, 'native', crateName, 'target', 'debug', filename)
        ]
      : []
  return [...targetQualified, ...hostFallbacks].find((candidate) => existsSync(candidate)) ?? null
}
