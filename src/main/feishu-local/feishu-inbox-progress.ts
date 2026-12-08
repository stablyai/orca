import type Database from '../sqlite/sync-database'

export function takeFeishuInboxProgress(
  db: Database.Database,
  account: string,
  mid: string
): boolean {
  return Boolean(
    db
      .prepare('UPDATE inbox SET progress=1 WHERE account=? AND mid=? AND progress=0')
      .run(account, mid).changes
  )
}
