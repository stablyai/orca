const QUEUE_ITEM_HELP = '--item <id>            Queue item id from topo automations queue list'
const QUEUE_INDEX_HELP = '--index <n>            Queue position, 1 is the front'

export const AUTOMATIONS_QUEUE_FLAG_HELP: Record<string, Record<string, string>> = {
  'automations queue add': {
    label: '--label <text>         Short handle the agent recognizes, such as OP-46',
    title: '--title <text>         One-line description',
    note: '--note <text>          Context for whoever takes the item',
    repo: '--repo <name>          Repository the item belongs to (display only)',
    worktree: '--worktree <id>        Workspace a resumed item continues in',
    source: '--source resume|todo   Defaults to resume with --worktree, else todo',
    index: '--index <n>            Insert at this position (1 is the front); default appends'
  },
  'automations queue remove': { item: QUEUE_ITEM_HELP },
  'automations queue move': { item: QUEUE_ITEM_HELP, index: QUEUE_INDEX_HELP }
}
