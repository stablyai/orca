import { join } from 'node:path'
import { resolveAbsoluteDirOverride } from '../../shared/file-access/absolute-dir-override'
import { readEnvironmentVariable } from '../../shared/shell/launch/environment-overlay'

/** Qoder 1.2.0 user config root: `<P>_CONFIG_DIR`, else `<P>_CLI_HOME/<dir>`, else `<home>/<dir>`; Qoder expands no `~`. */
export function qoderUserConfigDir(
  env: Readonly<Record<string, string | undefined>>,
  home: string,
  configDirName: '.qoder' | '.qoder-cn'
): string {
  const prefix = configDirName === '.qoder-cn' ? 'QODERCN' : 'QODER'
  const override = (suffix: string): string =>
    resolveAbsoluteDirOverride(readEnvironmentVariable(env, `${prefix}_${suffix}`), '')
  return override('CONFIG_DIR') || join(override('CLI_HOME') || home, configDirName)
}
