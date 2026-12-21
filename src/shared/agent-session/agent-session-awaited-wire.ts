/** An open async question: its row, which Skip names, and its text bounded like a status preview. */
export type AgentSessionAwaitedQuestion = {
  itemId: string
  text: string
  /** Set when the row asks one single-pick question with options (connectors show buttons). */
  singlePick?: true
  header?: string
  options?: { label: string; description?: string }[]
}

/** An open approval: the tool it asks to run and its command's first line, bounded like a status preview. */
export type AgentSessionAwaitedApproval = { tool: string; input?: string }
