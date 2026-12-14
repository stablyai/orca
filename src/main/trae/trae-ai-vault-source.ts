import { join } from 'node:path'
import type { AiVaultAgentSource } from '../ai-vault/discovery/session-scanner-agent-sources'
import { uniqueDirs, wslHomeSessionDirs } from '../ai-vault/discovery/session-scanner-roots'
import { resolveTraeCliHome } from './trae-cli-home'

export const TRAE_AGENT_SOURCE: AiVaultAgentSource = {
  rootDirs: (options, wslHomeDirs) =>
    uniqueDirs([
      options.traeSessionsDir ?? join(resolveTraeCliHome(), 'sessions'),
      ...wslHomeSessionDirs('trae', wslHomeDirs),
      ...(options.wslTraeSessionsDirs ?? [])
    ]),
  extensions: ['.jsonl']
}
