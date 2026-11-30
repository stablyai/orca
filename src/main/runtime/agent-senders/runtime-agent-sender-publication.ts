import { randomUUID } from 'node:crypto'
import {
  sameAgentSenderContent,
  type AgentSenderAssociation,
  type AgentSenderPublication,
  type AgentSenderRevision
} from '../../../shared/orchestration/mailbox/agent-sender-associations'
import { stripDispatchActorRows } from './agent-sender-terminal-scope'

export type AgentSenderScope = AgentSenderPublication & {
  associations: AgentSenderAssociation[]
  attachments: (AgentSenderAssociation & { homePeerFingerprint: string })[]
}
type Content = Omit<AgentSenderScope, 'revision'>

/** The host's one immutable sender publication and its worktree scopes. Its revision moves only
 *  when what clients read changes, so every delivery can say "unchanged" without the rows; the
 *  epoch is new for each runtime, so a replaced runtime is never mistaken for an older one. */
export class AgentSenderPublisher {
  constructor(
    private readonly ownsScope: (worktreeId: string) => boolean = () => false,
    /** The worktree scope whose frames carry a row. */
    private readonly scopeOfRow: (row: { paneKey: string; worktreeId: string }) => string = (row) =>
      row.worktreeId
  ) {}
  readonly epoch = randomUUID()
  private revision = 0
  private publication: AgentSenderPublication = this.stamp({
    associations: [],
    principals: [],
    attachments: []
  })
  private scoped = new Map<string, AgentSenderScope>()
  private framed = new Map<string, AgentSenderPublication>()
  private contents = new Map<string, Content>()
  private empty = this.stamp({ ...this.hostFields(), associations: [], attachments: [] })

  current(): AgentSenderPublication {
    return this.publication
  }

  /** A worktree's scope keeps its object, and its revision, until its own content changes. */
  scope(worktreeId: string): AgentSenderPublication {
    let scoped = this.scoped.get(worktreeId)
    if (!scoped) {
      const content = this.contents.get(worktreeId)
      scoped = content ? this.stamp(content) : this.empty
      if (this.ownsScope(worktreeId) || content) {
        this.scoped.set(worktreeId, scoped)
      }
    }
    return scoped
  }

  retireScope(worktreeId: string): void {
    this.scoped.delete(worktreeId)
    this.framed.delete(worktreeId)
  }

  hasScope(worktreeId: string): boolean {
    return this.scoped.has(worktreeId) || this.contents.has(worktreeId)
  }

  frame(worktreeId: string): AgentSenderPublication {
    const scope = this.scope(worktreeId)
    if (!this.framed.has(worktreeId) && this.hasScope(worktreeId)) {
      this.framed.set(worktreeId, scope)
    }
    return scope
  }

  acknowledgeFrame(worktreeId: string, scope: AgentSenderPublication): void {
    if (this.hasScope(worktreeId)) {
      this.framed.set(worktreeId, scope)
    }
  }

  changedScopes(worktreeIds: Iterable<string>): string[] {
    return [...worktreeIds].filter(
      (id) => this.framed.has(id) && this.framed.get(id) !== this.scope(id)
    )
  }

  scopeCountsForTest() {
    return { scoped: this.scoped.size, framed: this.framed.size }
  }

  /** A window graph reply: the rows only when the window's applied base is not current. */
  forGraph(base: AgentSenderRevision | undefined): {
    agentSenderAssociations?: AgentSenderPublication
    agentSenderRevision?: AgentSenderRevision
  } {
    const current = this.publication.revision
    return base && current && base.epoch === current.epoch && base.revision === current.revision
      ? { agentSenderRevision: current }
      : { agentSenderAssociations: this.publication }
  }

  /** Unread custody cannot prove any worker, including historical aliases; a relevant change retries. */
  withdrawDispatchActors(): void {
    const current = this.current()
    if (current.associations.some((row) => row.dispatchActor === true)) {
      this.publish({
        ...current,
        associations: stripDispatchActorRows(current.associations),
        attachments: [...current.attachments]
      })
    }
  }

  publish(next: Content): void {
    if (sameAgentSenderContent(next, this.publication)) {
      return
    }
    this.revision++
    this.publication = this.stamp(next)
    const host = this.hostFields()
    this.empty = this.stamp({ ...host, associations: [], attachments: [] })
    const contents = new Map<string, Content>()
    const contentOf = (worktreeId: string) => {
      let content = contents.get(worktreeId)
      if (!content) {
        content = { ...host, associations: [], attachments: [] }
        contents.set(worktreeId, content)
      }
      return content
    }
    for (const row of next.associations) {
      contentOf(this.scopeOfRow(row)).associations.push(row)
    }
    for (const row of next.attachments) {
      contentOf(this.scopeOfRow(row)).attachments.push(row)
    }
    this.contents = contents
    // Refresh only already-observed scopes; unobserved worktrees materialize lazily on scope() read.
    for (const [id, previous] of this.scoped) {
      const content = this.contents.get(id)
      if (content) {
        if (!sameAgentSenderContent(previous, content)) {
          this.scoped.set(id, this.stamp(content))
        }
      } else if (this.ownsScope(id)) {
        if (!sameAgentSenderContent(previous, this.empty)) {
          this.scoped.set(id, this.empty)
        }
      } else {
        this.scoped.delete(id)
      }
    }
    for (const id of this.framed.keys()) {
      if (!this.hasScope(id)) {
        this.framed.delete(id)
      }
    }
  }

  private stamp<T extends Content>(content: T): T & { revision: AgentSenderRevision } {
    return { ...content, revision: { epoch: this.epoch, revision: this.revision } }
  }

  private hostFields() {
    const { principals, peerFingerprint } = this.publication
    return { principals, ...(peerFingerprint ? { peerFingerprint } : {}) }
  }
}

export function sameAgentSenderKey(key: unknown[], other: unknown[]): boolean {
  return key.length === other.length && key.every((value, i) => value === other[i])
}
