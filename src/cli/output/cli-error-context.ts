import type { RemoteServerSelection } from '../hosts/remote-server-selection'

export type CliErrorContext = {
  commandPath?: readonly string[]
  /** The `--worktree` value this invocation sent; the runtime's error never echoes it. */
  worktreeSelector?: string
  worktreeServerFlag?: string
  /** Repeats this invocation's server in a follow-up command; also set for `--environment local`. */
  serverFlag?: string
  /** The runtime error omits the original --repo selector. */
  repoSelector?: string
  terminalSelector?: { value: string; serverFlag?: string; environmentId?: string }
  /** `terminal close --tab`, which needs a tab as well as a live terminal. */
  terminalWholeTab?: boolean
  /** True when --environment, --pairing-code, --host runtime:, or their env vars chose a server. */
  remoteServerSelected?: boolean
  /** How --environment, --pairing-code, --host runtime: or their env vars named that server. */
  remoteServer?: RemoteServerSelection
  /** Concise orchestration failures: compact JSON plus one `error: <code>: <message>` stderr line. */
  conciseOrchestration?: boolean
}
