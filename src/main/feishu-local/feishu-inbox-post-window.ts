import type Database from '../sqlite/sync-database'

export function startFeishuPostWindow(
  db: Database.Database,
  account: string,
  mid: string,
  now: number
): number | null {
  db.prepare(
    'UPDATE inbox SET first_post=? WHERE account=? AND mid=? AND first_post IS NULL AND review=0 AND reply_done=0'
  ).run(now, account, mid)
  const row = db
    .prepare('SELECT first_post,review,reply_done FROM inbox WHERE account=? AND mid=?')
    .get(account, mid)
  return row && !row.review && !row.reply_done
    ? typeof row.first_post === 'number'
      ? row.first_post
      : null
    : null
}
