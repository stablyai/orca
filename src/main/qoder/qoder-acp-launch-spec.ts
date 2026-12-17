import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'
import { createQoderLaunchSpec } from './qoder-acp-launch-spec-factory'

/** Forward only the launch-time context window from saved Arguments; Orca owns model, effort and permissions. */
function qoderUserLaunchArgs(tokens: readonly string[]): string[] {
  const forwarded: string[] = []
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]
    if (token === '--') {
      break
    }
    if (!token) {
      continue
    }
    const separator = token.indexOf('=')
    if ((separator === -1 ? token : token.slice(0, separator)) !== '--context-window') {
      continue
    }
    const next = tokens[index + 1]
    let value = ''
    if (separator === -1) {
      if (next && !next.startsWith('-')) {
        value = next
        index += 1
      }
    } else {
      value = token.slice(separator + 1)
    }
    if (/^[1-9]\d*$/.test(value)) {
      forwarded.push('--context-window', value)
    }
  }
  return forwarded
}

export const QODER_LAUNCH_SPEC: AcpLaunchSpec = createQoderLaunchSpec({
  agent: 'qoder',
  command: 'qodercli',
  configDirName: '.qoder',
  configDirEnv: 'QODER_CONFIG_DIR',
  userLaunchArgs: qoderUserLaunchArgs
})
