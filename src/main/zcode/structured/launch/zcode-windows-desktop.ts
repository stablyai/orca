import { stat } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { hasExplicitTuiLaunchCommand } from '../../../../shared/agent-launch/startup/tui-agent-launch-command-override'
import { resolveExecutableCommandAsync } from '../../../../shared/shell/command-resolution/node-cli-command-async-resolution'
import type { StructuredAgentCommandSettings } from '../../../native-chat/agent-launch/structured-agent-command-resolution'

async function regularFile(path: string): Promise<boolean> {
  return stat(path).then(
    (entry) => entry.isFile(),
    () => false
  )
}

/** Never pair the desktop runtime from one installation with the provider definitions from another. */
export async function findZcodeDesktopBundle(host: NodeJS.ProcessEnv) {
  const roots = new Set([
    host.LOCALAPPDATA && join(host.LOCALAPPDATA, 'Programs'),
    host.ProgramW6432,
    host.ProgramFiles
  ])
  for (const root of roots) {
    if (!root || !isAbsolute(root)) {
      continue
    }
    const resources = join(root, 'ZCode', 'resources')
    const script = join(resources, 'glm', 'zcode.cjs')
    const providers = join(resources, 'config', 'provider', 'zcode-builtin.json')
    if ((await regularFile(script)) && (await regularFile(providers))) {
      return { script, providers }
    }
  }
  return null
}

export async function resolveZcodeDesktopChat(
  settings: StructuredAgentCommandSettings,
  env: Readonly<Record<string, string>>,
  personalProfile: string | undefined
) {
  // Only opt into the desktop server for a profile explicitly selected in this agent's environment.
  if (
    process.platform !== 'win32' ||
    !personalProfile ||
    !isAbsolute(personalProfile) ||
    env.ZCODE_BUILTIN_PROVIDER_CONFIG_FILE ||
    hasExplicitTuiLaunchCommand(settings, 'zcode')
  ) {
    return null
  }
  const bundle = await findZcodeDesktopBundle(process.env)
  if (!bundle) {
    return null
  }
  const node = await resolveExecutableCommandAsync('node.exe', {
    pathEnv: env.PATH ?? env.Path ?? null
  })
  return node ? { command: node, prefixArgs: [bundle.script], providers: bundle.providers } : null
}
