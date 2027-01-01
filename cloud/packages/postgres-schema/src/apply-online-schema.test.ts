import { expect, it } from 'vitest'
import { applyOnlineSchema } from './apply-online-schema.js'

it('quotes the name of an invalid index it drops before rebuilding', async () => {
  const sent: string[] = []
  const create = 'CREATE INDEX CONCURRENTLY IF NOT EXISTS "Ready ""index" ON queue(id)'
  await applyOnlineSchema(
    [create],
    async (sql) => {
      sent.push(sql)
      if (sql.includes('pg_try_advisory_lock')) {
        return [{ locked: true }]
      }
      return sql.includes('indisvalid') ? [{ indisvalid: false }] : []
    },
    { eventPrefix: 'test' }
  )
  expect(sent.filter((sql) => /^(DROP|CREATE)/.test(sql))).toEqual([
    'DROP INDEX CONCURRENTLY IF EXISTS "Ready ""index"',
    create
  ])
})
