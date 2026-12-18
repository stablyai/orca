import { tmpdir } from 'node:os'
import { CATALOG_WINDOWS_GIT_MISSING } from '../../../shared/plugins/catalog/plugin-marketplace-errors'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { probeGitAvailability } from '../../git/command-runner/host-routing/git-availability'
import { predictLocalGitRunsIn } from '../../git/command-runner/host-routing/git-runs-in'
import { isMissingCommandBinaryError } from '../../git/command-runner/process-capture/exec-error'

export async function rethrowCatalogGitError(error: unknown): Promise<never> {
  if (process.platform !== 'win32' || !isMissingCommandBinaryError(error)) {
    throw error
  }
  // A deleted checkout also causes spawn ENOENT. Confirm against the catalog's temp root.
  const cwd = tmpdir()
  if (predictLocalGitRunsIn(cwd) === 'host') {
    const available = await probeGitAvailability(gitExecFileAsync, { cwd, timeout: 1500 }).catch(
      () => undefined
    )
    if (available === false) {
      throw new Error(CATALOG_WINDOWS_GIT_MISSING, { cause: error })
    }
  }
  throw error
}
