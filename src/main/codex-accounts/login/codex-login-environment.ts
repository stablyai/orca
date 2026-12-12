import { withCliRuntimeOnPathAsync } from '../../../shared/shell/command-resolution/node-cli-command-async-resolution'
import { withSettingsProxyEnv } from '../../network/configured-proxy-child-env'

/** The host login child's env: the CLI's PATH, this account's home, and Orca's proxy setting. */
export async function codexLoginEnvironment(
  codexCommand: string,
  managedHomePath: string
): Promise<NodeJS.ProcessEnv> {
  const env = await withCliRuntimeOnPathAsync(codexCommand, {
    ...process.env,
    CODEX_HOME: managedHomePath
  })
  return withSettingsProxyEnv(env) ?? env
}
