import { homedir } from 'node:os'
import { join } from 'node:path'
import { grokAgentHostProjectsDir } from '#shared/agent-hook-listener/providers/grok/grok-agent-host-paths'
import {
  resolveGrokHomeDir,
  resolveGrokSessionsDir
} from '#shared/agent-hook-listener/providers/grok/grok-session-paths'
import { isGrokLegacySummaryPath } from '#shared/ai-vault/session-display/ai-vault-session-log-resource'
import type { AiVaultAgentSource } from '../../discovery/ai-vault-agent-source'
import {
  AGENT_SESSION_HOME_SEGMENTS,
  uniqueDirs,
  wslHomeSessionDirs
} from '../../discovery/session-scanner-roots'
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
            grokAgentHostProjectsDir(resolveGrokHomeDir()),
            ...AGENT_SESSION_HOME_SEGMENTS['grok-agent-host-daemon'].map((segments) =>
              join(homedir(), ...segments)
            )
          ]),
      ...(['grok', 'grok-agent-host', 'grok-agent-host-daemon'] as const).flatMap((agent) =>
        wslHomeSessionDirs(agent, wslHomeDirs)
      )
    ]),
  extensions: ['.json', '.jsonl'],
  // Legacy summaries sit at depth 2; agent-host transcripts sit at depth 3.
  directoryPredicate: (_name, depth) => depth <= 2,
  filePredicate: (file) =>
    grokAgentHostMetadataPath(file) !== undefined ||
    (isGrokLegacySummaryPath(file) && !isInsideGrokAgentHostStore(file)),
  contentDependencyPath: grokAgentHostMetadataPath,
  hasContentDependency: (file) => grokAgentHostMetadataPath(file) !== undefined,
  mergeRootDiscoveries: true
}
