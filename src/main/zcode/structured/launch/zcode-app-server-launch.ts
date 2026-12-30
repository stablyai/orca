import type { StructuredAgentCommandSettings } from '../../../native-chat/agent-launch/structured-agent-command-resolution'
import { prepareZcodeAccount } from '../credentials/zcode-account-config-push'
import { unknownZcodePreferences } from './zcode-runtime-preferences'
import { resolveZcodeRuntime, zcodeRuntimeEntry } from './zcode-runtime-resolution'

// Safe ZCODE_* env vars preserved when spawning a ZCode app-server child.
// All other inherited desktop ZCODE_* vars are stripped so a parent ZCode desktop cannot hijack Orca.
const ZCODE_INHERITED_ENV_KEEP: ReadonlySet<string> = new Set([
  'ZCODE_STORAGE_DIR',
  'ZCODE_SESSION_DB_PATH',
  'ZCODE_PERSONAL_PROVIDER_CONFIG_FILE',
  'ZCODE_CLI_CREDENTIALS_FILE',
  'ZCODE_CLI_SETTINGS_FILE',
  'ZCODE_CREDENTIAL_SECRET',
  'ZCODE_CREDENTIAL_SECRET_FILE',
  'ZCODE_DATA_BASE_DIR',
  'ZCODE_NODE',
  'ZCODE_BASE_URL'
])

export async function resolveZcodeAppServer(
  baseEnv: Record<string, string>,
  settings: StructuredAgentCommandSettings
) {
  const runtime = await resolveZcodeRuntime(baseEnv, settings)
  const prepared = await prepareZcodeAccount(baseEnv, runtime, settings)
  const env = { ...baseEnv, ...runtime.extraEnv }
  // Remove from both overlays: even the legacy ZCODE_SESSION_DB can override a scratch DB.
  const envToDelete: string[] = []
  for (const key of new Set([...Object.keys(process.env), ...Object.keys(env)])) {
    const name = process.platform === 'win32' ? key.toUpperCase() : key
    if (name.startsWith('ZCODE_') && !ZCODE_INHERITED_ENV_KEEP.has(name)) {
      delete env[key]
      if (!(name in prepared.env)) {
        envToDelete.push(key)
      }
    } else if (process.platform === 'win32' && name in prepared.env && key !== name) {
      delete env[key]
    }
  }
  return {
    command: runtime.command,
    args: [...runtime.prefixArgs, 'app-server', '--stdio'],
    runtimeKind: runtime.kind,
    env: { ...env, ...prepared.env },
    envToDelete,
    account: prepared.account,
    unknownPreferences: await unknownZcodePreferences(zcodeRuntimeEntry(runtime))
  }
}
