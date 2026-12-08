import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import {
  resolveGrokHomeDir,
  resolveGrokSessionsDir
} from '../../../../shared/agent-hook-listener/providers/grok/grok-session-paths'
import type { AiVaultAgentSource } from '../../discovery/session-scanner-agent-sources'
import { uniqueDirs } from '../../discovery/session-scanner-roots'
import {
  grokAgentHostMetadataPath,
  isInsideGrokAgentHostStore
} from './session-scanner-grok-agent-host-paths'

/** Legacy CLI summaries and the newer terminal/Desktop transcript stores are all Grok sessions. */
export const GROK_AGENT_SOURCE: AiVaultAgentSource = {
  rootDirs: (options, wslHomeDirs) =>
    uniqueDirs([
      ...(options.grokSessionsDir !== undefined
        ? [options.grokSessionsDir]
        : [
            resolveGrokSessionsDir(),
            join(resolveGrokHomeDir(), 'agent-host', 'projects'),
            join(homedir(), '.grok', 'agent-host-daemon', 'projects')
          ]),
      ...wslHomeDirs.flatMap((home) => [
        join(home, '.grok', 'sessions'),
        join(home, '.grok', 'agent-host', 'projects'),
        join(home, '.grok', 'agent-host-daemon', 'projects')
      ])
    ]),
  extensions: ['.json', '.jsonl'],
  filePredicate: (file) =>
    grokAgentHostMetadataPath(file) !== undefined ||
    (basename(file) === 'summary.json' && !isInsideGrokAgentHostStore(file)),
  contentDependencyPath: grokAgentHostMetadataPath,
  mergeRootDiscoveries: true
}
