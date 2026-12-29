// node:sqlite stand-in for a Durable Object's SqlStorage and storage.transaction(async), with the
// object semantics the adapter relies on: BEGIN is refused, a throwing transaction rolls back.
import { DatabaseSync } from 'node:sqlite'
import type { ObjectSql } from '../src/object-database'

export function nodeObjectSql(db = new DatabaseSync(':memory:')): ObjectSql {
  return {
    exec(text, ...params) {
      if (/^\s*(BEGIN|SAVEPOINT|COMMIT|ROLLBACK|RELEASE)\b/i.test(text)) {
        throw new Error('use storage.transaction()')
      }
      const statement = db.prepare(text)
      const bound = params as never[]
      const rows =
        statement.columns().length > 0
          ? (statement.all(...bound) as Record<string, unknown>[])
          : (statement.run(...bound), [])
      return { toArray: () => rows }
    }
  }
}
