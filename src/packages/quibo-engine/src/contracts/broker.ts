import type { Actor } from './records'

/** One of the fixed things Quibo does with an organisation's credential. No other exists. */
export type BrokerOperation =
  | { kind: 'push' }
  | { kind: 'pr-open'; title: string; body: string }
  | { kind: 'pr-view' }
  | { kind: 'pr-edit'; title?: string; body?: string }
  | { kind: 'pr-comment'; body: string }
  | { kind: 'pr-checks' }
  /** Replies in a thread that this bot opened and resolves it. Never for an agent. */
  | { kind: 'thread-answer'; thread: string; author: string; body: string }
  | { kind: 'issue-view'; number: number }
  | { kind: 'fetch'; branch: string }
  | { kind: 'gh-read'; args: string[] }
  | {
      kind: 'launch'
      worktreeId: string
      agent: string
      prompt: string
      env: Record<string, string>
      scripts: { posix: string; powershell: string }
    }
  | { kind: 'check'; nonce: string; repositories: string[] }

/** What an operation may touch, from the engine's own records and never from who asks. */
export type BrokerScope = {
  /** For the audit line only. */
  who: string
  /** The app's folder on this computer or its GitHub address; null when it has no repository. */
  repository: string | null
  workspacePath: string | null
  branch: string | null
}

export type BrokerRequest = BrokerScope & {
  by: 'agent' | 'engine'
  remote: string
  base: string
  operation: BrokerOperation
}

export type BrokerAnswer = { ok: boolean; refused?: true; output: string }

export type BrokerStatus = {
  enabled: boolean
  machineId: string | null
  /** Why this engine cannot use the broker, or null. */
  unsupported: string | null
}

export type BrokerService = {
  status: (actor: Actor) => Promise<BrokerStatus>
  /** For the Quibo app: what one id it was sent stands for. Works once. */
  take: (actor: Actor, id: string) => Promise<BrokerRequest | null>
  /** Proves that the asking app runs on this computer and that the saved credential works. */
  check: (actor: Actor, nonce: string) => Promise<BrokerAnswer>
}
