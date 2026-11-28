/** The line Orca puts at the top of a folder-context file it owns for `agentName`. */
export const header = (agentName: string): string =>
  `<!-- Orca writes this file for ${agentName} chats in this folder; edits are replaced. -->`

export const BLOCK_START = '<!-- orca:begin -->'
export const BLOCK_END = '<!-- orca:end -->'
