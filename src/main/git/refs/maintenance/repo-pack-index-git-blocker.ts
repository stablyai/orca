import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import {
  hasCustomGitExecPath,
  supportsGeometricMaintenance,
  withoutLegacyGitConfigEnv
} from './repo-pack-repack-guards'

/** Only a geometric run publishes its index before deleting packs; gc and incremental-repack do not. */
export async function findHeldLockGitBlocker(
  repoPath: string,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal
): Promise<'git_version' | 'git_config' | undefined> {
  const options = {
    cwd: repoPath,
    hostGit: true as const,
    admissionTier: 'background' as const,
    signal
  }
  const { stdout: version } = await gitExecFileAsync(['--version'], { ...options, env })
  if (hasCustomGitExecPath(env) || !supportsGeometricMaintenance(version.trim())) {
    return 'git_version'
  }
  const { stdout: config } = await gitExecFileAsync(['config', '--list', '-z'], {
    ...options,
    env: withoutLegacyGitConfigEnv(env)
  })
  const values = new Map(
    config
      .split('\0')
      .filter(Boolean)
      .map((record) => {
        const separator = record.indexOf('\n')
        return separator === -1
          ? ([record, 'true'] as const)
          : ([record.slice(0, separator), record.slice(separator + 1).toLowerCase()] as const)
      })
  )
  const isOn = (key: string): boolean =>
    values.has(key) && !['', '0', 'false', 'no', 'off'].includes(values.get(key) ?? '')
  const allowed =
    // Geometric is also Git's default when no strategy is set.
    (values.get('maintenance.strategy') ?? 'geometric') === 'geometric' &&
    !isOn('maintenance.gc.enabled') &&
    !isOn('maintenance.incremental-repack.enabled') &&
    (!values.has('core.multipackindex') || isOn('core.multipackindex')) &&
    // Git then trusts indexed packs to be complete, which this index does not promise.
    (!values.has('repack.midxmustcontaincruft') || isOn('repack.midxmustcontaincruft')) &&
    // The scratch repository would not inherit either of these.
    !values.has('core.sharedrepository') &&
    (values.get('extensions.objectformat') ?? 'sha1') === 'sha1'
  return allowed ? undefined : 'git_config'
}
