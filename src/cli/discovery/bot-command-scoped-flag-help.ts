const BOT_ITEM_TITLE_HELP = "--title <text>         The item's title"

const BOT_ITEM_FORCE_HELP =
  '--force                Close the item even if an open or draft PR, live worker or active wait is linked'

export const BOT_COMMAND_SCOPED_FLAG_HELP: Record<string, Record<string, string>> = {
  'bot context': {
    bot: '--bot <name>           Target bot by name or id (default: calling bot chat)',
    run: '--run <run_id>         Narrow workers to one orchestration Run',
    here: '--here                 Only items belonging to the calling chat',
    all: '--all                  Include closed items and released workers',
    'include-remote':
      '--include-remote       Include paired-server worktrees and remote worker observations',
    limit: '--limit <1-100>        Maximum rows per section (1-100)',
    'items-cursor': '--items-cursor <c>     Continuation cursor for the items section',
    'workers-cursor': '--workers-cursor <c>   Continuation cursor for the workers section'
  },
  'bot item add': {
    title: BOT_ITEM_TITLE_HELP,
    for: '--for bot:<name>       Make the item for another bot'
  },
  'bot item set': {
    title: BOT_ITEM_TITLE_HELP,
    comment: '--comment <text>       Add a comment with this change',
    'expected-version': '--expected-version <n> Only write if the item is still at this version',
    force:
      '--force                Close the item even if open work is linked (with --status done or canceled)'
  },
  'bot item comment': { text: "--text <text>          The comment's text" },
  'bot item done': { force: BOT_ITEM_FORCE_HELP },
  'bot item cancel': { force: BOT_ITEM_FORCE_HELP },
  'bot item link': { ref: '--ref <ref>            A worker, PR, URL or file to link' },
  'bot item list': { cursor: '--cursor <c>           Cursor printed with the previous page' }
}
