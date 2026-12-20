import type { Actor, Timestamp } from './records'

export type DefinitionKind = 'agent' | 'skill'

export type DefinitionSummary = {
  kind: DefinitionKind
  name: string
  description: string | null
  disabled: boolean
  version: number
  updatedAt: Timestamp
}

/** One Markdown file with YAML frontmatter, as agent tools read it. */
export type Definition = DefinitionSummary & { content: string }

export type DefinitionInput = {
  kind: DefinitionKind
  name: string
  content: string
  /** The version that was edited; leave it out to create. */
  version?: number
}

/** Changes are for people who own or administer the organisation. */
export type DefinitionService = {
  list(actor: Actor): Promise<DefinitionSummary[]>
  /** With content, for runners to put into checkouts. */
  enabled(): Promise<Definition[]>
  get(actor: Actor, kind: DefinitionKind, name: string): Promise<Definition>
  save(actor: Actor, input: DefinitionInput): Promise<Definition>
  setDisabled(
    actor: Actor,
    kind: DefinitionKind,
    name: string,
    disabled: boolean
  ): Promise<Definition>
}
