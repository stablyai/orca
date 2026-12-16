import { openCodeTakesConfigDirInstructions } from './opencode-instructions-config-dir'
import { readOpenCodeInlineConfig } from './opencode-inline-config'

const OPENCODE_LOOK_AROUND_AGENT = 'orca-look-around'

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? { ...value } : null
}

/** Adds a dedicated primary agent whose rules append after user and global rules. Null refuses a
 *  launch when the inline JSON or OpenCode generation cannot carry that policy intact. */
export function withOpenCodeLookAroundPolicy(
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
