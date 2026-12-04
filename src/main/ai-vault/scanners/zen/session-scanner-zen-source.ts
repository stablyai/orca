import { join } from 'node:path'
import { getZenHomeDir } from '../../../zen/hook-settings'
import type { AiVaultAgentSource } from '../../discovery/session-scanner-agent-sources'

// zen keeps one project directory per workspace: `projects/<key>/sessions/<id>.jsonl`.
// The project tree also holds `runs.jsonl` and backup manifests, so the predicate is exact.
// `projects/<project>/sessions/<id>.jsonl` (and the pre-project `sessions/<id>.jsonl`);
// the project tree's `runs.jsonl` and backup manifests never match.
const ZEN_SESSION_LOG_RE = /(?:^|\/)sessions\/[^/]+\.jsonl$/

export function isZenSessionLogPath(filePath: string): boolean {
  return ZEN_SESSION_LOG_RE.test(filePath.replaceAll('\\', '/'))
}

/** Scans `~/.zenagent/projects/<project>/sessions/*.jsonl` plus the pre-project flat store. */
export const ZEN_AGENT_SOURCE: AiVaultAgentSource = {
  rootDirs: (options, wslHomeDirs) => [
    options.zenSessionsDir ?? join(getZenHomeDir(), 'projects'),
    ...wslHomeDirs.flatMap((home) => [
      join(home, '.zenagent', 'projects'),
      join(home, '.zenagent', 'sessions')
    ]),
    // The pre-project flat store sits under the same home as `projects`, so it follows a custom
    // ZENAGENT_HOME — and an explicit override (fixtures, tests) replaces the whole home tree,
    // or a developer's real transcripts would join that scan.
    ...(options.zenSessionsDir === undefined ? [join(getZenHomeDir(), 'sessions')] : [])
  ],
  extensions: ['.jsonl'],
  filePredicate: isZenSessionLogPath,
  dedupeRealRootDirs: true
}
