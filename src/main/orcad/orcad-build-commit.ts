import { readFile, realpath } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { ORCAD_CLI_PACKAGE_FILENAME } from '../../shared/remote-runtime/orcad-distribution/orcad-artifacts'
import { setRuntimeBuildCommit } from '../runtime/hosts/runtime-build-commit'

/** Written beside the server by the Orca Cloud golden build (sandbox-control image/source-build.sh). */
export const ORCAD_SOURCE_COMMIT_FILENAME = 'SOURCE_COMMIT'

const FULL_COMMIT = /^[0-9a-f]{40}$/

async function readText(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8')
  } catch {
    return null
  }
}

/**
 * The commit this orcad bundle was built from. SOURCE_COMMIT wins: a golden built from uploaded
 * source runs `git rev-parse` on a synthetic commit, so the package stamp there is not the real one.
 */
export async function readOrcadBuildCommit(installRoot: string): Promise<string | null> {
  const stamped = (await readText(join(installRoot, ORCAD_SOURCE_COMMIT_FILENAME)))
    ?.trim()
    .toLowerCase()
  if (stamped && FULL_COMMIT.test(stamped)) {
    return stamped
  }
  const pkg = await readText(join(installRoot, ...ORCAD_CLI_PACKAGE_FILENAME.split('/')))
  if (!pkg) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(pkg)
    const commit =
      parsed && typeof parsed === 'object' && 'commit' in parsed ? parsed.commit : undefined
    return typeof commit === 'string' && FULL_COMMIT.test(commit) ? commit : null
  } catch {
    return null
  }
}

/**
 * Publishes this build's commit for status.get (desktops tell which build a cloud sandbox runs).
 * Async read: a status.get answered in the first milliseconds simply omits it.
 */
export function publishOrcadBuildCommit(): void {
  void orcadInstallRootAsync()
    .then((root) => (root ? readOrcadBuildCommit(root) : null))
    .then(setRuntimeBuildCommit, () => {})
}

/** The bundle root beside the real entry script, as resolveOrcadInstallRoot finds it, without sync fs. */
async function orcadInstallRootAsync(scriptPath = process.argv[1]): Promise<string | null> {
  if (!scriptPath) {
    return null
  }
  const absolute = resolve(scriptPath)
  return dirname(await realpath(absolute).catch(() => absolute))
}
