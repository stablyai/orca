// Keeps a benchmarked agent away from the real Orca, real sessions, browsers and the network. Only the
// agent program itself may use the network, to reach its model; nothing it starts can.
import { homedir } from 'node:os'
import { join } from 'node:path'

const quoted = (path: string): string => JSON.stringify(path)
const each = (kind: 'subpath' | 'literal', paths: string[]): string =>
  paths.map((path) => `(${kind} ${quoted(path)})`).join(' ')

// A rule that names an operation beats one with a wildcard, so `file-read-data` is named again at the end.
/** `program` and `own` are real paths; `own` is what this run made and may use. */
export function sandboxProfile(input: { program: string; own: string[] }): string {
  if (process.platform !== 'darwin') {
    throw new Error(
      'The plain agent eval blocks real services with sandbox-exec, so it needs macOS.'
    )
  }
  const home = homedir()
  const at = (...names: string[]) => names.map((name) => join(home, name))
  const agent = `(process-path ${quoted(input.program)})`
  const support = 'Library/Application Support'
  return `(version 1)
(allow default)
(deny network*)
(allow network* ${agent})
(deny process-exec* ${each('subpath', ['/Applications', '/System/Applications', '/System/Library/CoreServices', ...at('Applications')])} ${each('literal', ['/usr/bin/open', '/usr/bin/osascript', '/usr/bin/sandbox-exec', '/usr/bin/ssh'])})
(allow process-exec* (subpath "/Applications/Xcode.app/Contents/Developer"))
(deny file-read* file-write* ${each('subpath', at(`${support}/orca`, `${support}/orca-dev`, `${support}/orca-dev-wt`, `${support}/orca-notif-e2e`, '.orca', `${support}/Google`, `${support}/Microsoft Edge`, `${support}/BraveSoftware`, `${support}/Firefox`, `${support}/Arc`, 'Library/Safari', 'orca', 'orca-lanes', 'stably'))})
(deny file-write* (subpath ${quoted(home)}))
(allow file-write* (require-all ${agent} (require-any ${each('subpath', at('.claude', '.codex', '.gemini', '.cache', '.local/state', '.local/share/claude', 'Library/Caches', 'Library/Keychains', 'Library/Logs'))} (regex #"^${home}/\\.claude\\.json"))))
(allow file-write* ${each('subpath', at(`${support}/rtk`, '.gemini/antigravity-cli/brain'))})
(deny file-read-data ${each('subpath', at('.claude/projects', '.codex/sessions', '.codex/archived_sessions', '.gemini/antigravity-cli/conversations'))})
(allow file-read-data (require-all ${agent} (require-any ${each('subpath', at('.claude/projects', '.codex/sessions', '.codex/archived_sessions', '.gemini/antigravity-cli/conversations'))})))
(allow file-read* file-write* file-read-data ${each('subpath', input.own)})
`
}
