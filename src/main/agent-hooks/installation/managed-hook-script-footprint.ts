import { lstatSync } from 'node:fs'
import { join } from 'node:path'
import { AGENT_HOOK_TARGETS } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { ANTIGRAVITY_MANAGED_SCRIPT_FILE_NAMES } from '../../antigravity/hook-events'
import { CURSOR_WINDOWS_PROMPT_WRAPPER_FILE_NAME } from '../../cursor/hook-script'
import { DSH_MANAGED_HOOKS_FILE_NAME } from '../../dsh/hook-settings'
import { MUSE_MANAGED_HOOKS_FILE_NAME } from '../../muse/hook-settings'
import { WINDOWS_NATIVE_HOOK_EXECUTABLE_NAME } from './commands/windows-native-hook-executable'
import {
  combineAgentHookFootprints,
  readAgentHookFootprintDirectory,
  type AgentHookFootprint
} from './agent-hook-footprint-file'

const GROK_OWNER_DIR_NAME = 'grok-owners'
const GROK_OWNER_FILE_PATTERN = /^owner-([\da-f-]{36})\.json$/i

const SHARED_HOOK_NAMES = new Set([
  ...AGENT_HOOK_TARGETS.flatMap((agent) =>
    ['sh', 'cmd', 'ps1'].map((ext) => `${agent}-hook.${ext}`)
  ),
  ...['claude', 'openclaude', 'qoder', 'qoder-cn', 'qwen-code', 'codebuddy'].flatMap((agent) =>
    ['sh', 'cmd', 'installed'].map((ext) => `${agent}-statusline.${ext}`)
  ),
  ...ANTIGRAVITY_MANAGED_SCRIPT_FILE_NAMES,
  'antigravity-hook-post.cjs',
  CURSOR_WINDOWS_PROMPT_WRAPPER_FILE_NAME,
  DSH_MANAGED_HOOKS_FILE_NAME,
  MUSE_MANAGED_HOOKS_FILE_NAME,
  WINDOWS_NATIVE_HOOK_EXECUTABLE_NAME.toLowerCase()
])

export function readManagedHookScriptFootprint(home: string, dataRoot: string): AgentHookFootprint {
  const inspectScript = (name: string, path: string): AgentHookFootprint => {
    const key = process.platform === 'win32' ? name.toLowerCase() : name
    if (key === GROK_OWNER_DIR_NAME) {
      return readAgentHookFootprintDirectory(path, 256, (ownerName, ownerPath) => {
        if (!GROK_OWNER_FILE_PATTERN.test(ownerName)) {
          return 'absent'
        }
        return lstatSync(ownerPath).isFile() ? 'present' : 'unknown'
      })
    }
    if (!SHARED_HOOK_NAMES.has(key)) {
      return 'absent'
    }
    const entry = lstatSync(path)
    return entry.isFile() ? 'present' : 'unknown'
  }
  const shared = readAgentHookFootprintDirectory(
    join(home, '.orca', 'agent-hooks'),
    256,
    inspectScript
  )
  if (shared === 'present') {
    return shared
  }
  const historical = readAgentHookFootprintDirectory(
    join(dataRoot, 'agent-hooks'),
    256,
    inspectScript
  )
  return combineAgentHookFootprints([shared, historical])
}
