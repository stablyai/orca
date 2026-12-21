import { openCodeTakesConfigDirInstructions } from './opencode-instructions-config-dir'
import { readOpenCodeInlineConfig } from './opencode-inline-config'
import {
  overlayLaunchEnvironment,
  readEnvironmentVariable
} from '../../shared/shell/launch/environment-overlay'
import type { ReadOnlySessionMode } from '../bots/bot-look-around-policy'
import { resolveProviderChildEnv } from '../provider-process/provider-process-launch'

const OPENCODE_LOOK_AROUND_AGENT = 'orca-look-around'

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? { ...value } : null
}

/** Adds a dedicated primary agent whose rules append after user and global rules. Null refuses a
 *  launch when the inline JSON or OpenCode generation cannot carry that policy intact. */
function withOpenCodeLookAroundPolicy(
  content: string | undefined,
  version: string | null
): string | null {
  const config = readOpenCodeInlineConfig(content)
  if (!config || version === null) {
    return null
  }
  if (openCodeTakesConfigDirInstructions(version)) {
    const agents = config.agents === undefined ? {} : record(config.agents)
    if (!agents) {
      return null
    }
    return JSON.stringify({
      ...config,
      default_agent: OPENCODE_LOOK_AROUND_AGENT,
      agents: {
        ...agents,
        [OPENCODE_LOOK_AROUND_AGENT]: {
          mode: 'primary',
          permissions: [
            { action: '*', resource: '*', effect: 'deny' },
            ...['read', 'grep', 'glob', 'external_directory'].map((action) => ({
              action,
              resource: '*',
              effect: 'allow'
            })),
            { action: 'execute', resource: '*', effect: 'allow' },
            { action: 'shell', resource: '*', effect: 'ask' }
          ]
        }
      }
    })
  }
  const agents = config.agent === undefined ? {} : record(config.agent)
  if (!agents) {
    return null
  }
  return JSON.stringify({
    ...config,
    default_agent: OPENCODE_LOOK_AROUND_AGENT,
    agent: {
      ...agents,
      [OPENCODE_LOOK_AROUND_AGENT]: {
        mode: 'primary',
        permission: {
          '*': 'deny',
          read: 'allow',
          grep: 'allow',
          glob: 'allow',
          list: 'allow',
          external_directory: 'allow',
          bash: 'ask'
        }
      }
    }
  })
}

export function withOpenCodeLookAroundEnv(
  launch: { env: Record<string, string>; envToDelete: string[] },
  readOnly: ReadOnlySessionMode | null,
  versioned: { spec: { agent: string }; launchedVersion: string | null },
  inherited: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform
): { env: Record<string, string>; envToDelete: string[] } {
  const { spec, launchedVersion } = versioned
  if (readOnly !== 'look-around' || (spec.agent !== 'opencode' && spec.agent !== 'opencode2')) {
    return launch
  }
  const key = 'OPENCODE_CONFIG_CONTENT'
  const policy = withOpenCodeLookAroundPolicy(
    readEnvironmentVariable(resolveProviderChildEnv(launch, inherited), key, platform),
    launchedVersion
  )
  if (policy === null) {
    throw new Error(
      'OpenCode could not apply the Look around read-only policy, so the look did not start'
    )
  }
  return overlayLaunchEnvironment(launch, platform, { [key]: policy })
}
