import { paneCacheKeyMatchesTab } from '../panes/pane-cache-keys'
import type { PaneKeyAliases } from '../panes/pane-key-aliases'
import type { RevisionedMap } from '../persistence/revisioned-map'
import {
  type AgentExitEvidence,
  forgetAgentExit,
  recordAgentExit,
  releaseAgentExitKey
} from './agent-exit-evidence'

/** Proven agent exits, which outlive the rows they reconcile, under every alias of their pane. */
export class AgentExits {
  constructor(
    private readonly exits: RevisionedMap<string, AgentExitEvidence>,
    private readonly aliases: Pick<PaneKeyAliases, 'resolve'>,
    private readonly saveSoon: () => void
  ) {}

  get(paneKey: string): AgentExitEvidence | undefined {
    return this.exits.get(paneKey)
  }

  /** The exit of whichever pane `paneKey` reaches now, else the one recorded under it. */
  of(paneKey: string): AgentExitEvidence | undefined {
    return this.exits.get(this.aliases.resolve(paneKey)) ?? this.exits.get(paneKey)
  }

  record(
    paneKeys: Iterable<string>,
    ended: Parameters<typeof recordAgentExit>[2],
    exitedAt: number
  ): void {
    recordAgentExit(this.exits, paneKeys, ended, exitedAt)
  }

  markProven(paneKey: string): void {
    const exit = this.of(paneKey)
    if (exit) {
      exit.proven = true
    }
  }

  withdrawProof(paneKey: string): void {
    delete this.of(paneKey)?.proven
  }

  /** A successor or worker attach invalidates the old agent's exit. */
  forget(paneKey: string): void {
    const forgotten = forgetAgentExit(this.exits, paneKey)
    if (forgetAgentExit(this.exits, this.aliases.resolve(paneKey)) || forgotten) {
      this.saveSoon()
    }
  }

  /** An exit recorded before a launch belongs to the process that launch replaced. */
  forgetBefore(paneKey: string, launchedAt: number): void {
    if ((this.exits.get(paneKey)?.at ?? Infinity) < launchedAt) {
      this.forget(paneKey)
    }
  }

  /** The pane's exit also answers under its new key. */
  extend(from: string, toPaneKey: string): void {
    const exit = this.exits.get(from)
    if (exit) {
      exit.paneKeys.add(toPaneKey)
      this.exits.set(toPaneKey, exit)
    }
  }

  /** Exits outlive their rows, so a closed tab's are matched by key. Answers whether any went. */
  releaseTab(tabId: string): boolean {
    let released = false
    for (const key of this.exits.keys()) {
      if (paneCacheKeyMatchesTab(key, tabId)) {
        released = releaseAgentExitKey(this.exits, key) || released
      }
    }
    return released
  }
}
