import {
  resolveStructuredAgentCommand,
  type StructuredAgentCommandSettings
} from '../../../native-chat/agent-launch/structured-agent-command-resolution'
import { hasExplicitTuiLaunchCommand } from '../../../../shared/agent-launch/startup/tui-agent-launch-command-override'
import {
  readBundledZcodeAppVersion,
  zcodeBundledLaunch,
  zcodeProviderEnv
} from './zcode-runtime-resolution'
import {
  ZCODE_APP_SERVER_ARGS,
  ZCODE_INHERITED_ENV_KEEP
} from './zcode-structured-launch-resolution'
import { zcodeStructuredLaunchArgs } from './zcode-structured-launch-args'

// The zcode launch a headless operation (catalog probe, conversation fork) runs: the same
// precedence a chat session uses, without a chat child of its own.

export type ZcodeHeadlessLaunch = {
  command: string
  args: string[]
  env: Record<string, string>
}

export async function zcodeHeadlessLaunch(
  environment: NodeJS.ProcessEnv,
  overrides?: {
    commandSettings?: StructuredAgentCommandSettings
    launchArgs?: string[]
  }
): Promise<ZcodeHeadlessLaunch> {
  const pathEnv = environment.PATH ?? environment.Path ?? null
  // An explicit command override outranks the bundle, matching the chat launch's precedence;
  // the bundle stays the no-config default so a WSL host without the CLI still reaches it.
  const bundled = hasExplicitTuiLaunchCommand(overrides?.commandSettings ?? {}, 'zcode')
    ? null
    : await zcodeBundledLaunch(pathEnv)
  const resolved = bundled
    ? null
    : resolveStructuredAgentCommand('zcode', overrides?.commandSettings ?? {}, {
        pathEnv,
        ...(environment.HOME ? { homePath: environment.HOME } : {})
      })
  const configuredArgs = zcodeStructuredLaunchArgs(overrides?.launchArgs ?? [])
  const runtime = bundled ? (bundled.args[0] ?? resolved?.command) : (resolved?.command ?? 'zcode')
  const providerEnv = zcodeProviderEnv(runtime)
  if (providerEnv.ZCODE_BUILTIN_PROVIDER_CONFIG_FILE === undefined) {
    const version = readBundledZcodeAppVersion(runtime)
    if (version) {
      providerEnv.ZCODE_APP_VERSION = version
    }
  }
  // A desktop parent's ZCODE_* variables flip the backend out of the protocol this speaks;
  // the keep list matches the chat launch's so every backend sees the same secrets.
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(environment)) {
    if (value !== undefined && !(key.startsWith('ZCODE_') && !ZCODE_INHERITED_ENV_KEEP.has(key))) {
      env[key] = value
    }
  }
  return {
    command: bundled?.command ?? resolved!.command,
    args: [
      ...(bundled ? [...bundled.prefixArgs, ...bundled.args] : [...resolved!.prefixArgs]),
      ...configuredArgs,
      ...ZCODE_APP_SERVER_ARGS
    ],
    env: { ...env, ...bundled?.env, ...providerEnv }
  }
}
