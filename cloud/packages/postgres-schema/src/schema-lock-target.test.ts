import { describe, expect, it } from 'vitest'
import {
  requireSchemaLockTarget,
  schemaLockTarget
} from './schema-lock-target.js'

describe('catalog name folding', () => {

  it('reads a column drop as skipped once the column is gone, and refuses one without IF EXISTS', () => {
    expect(schemaLockTarget('ALTER TABLE t DROP COLUMN IF EXISTS Old_Col')).toEqual({
      kind: 'column',
      table: 't',
      name: 'old_col',
      skipWhen: 'absent'
    })
    expect(() => requireSchemaLockTarget('ALTER TABLE t DROP COLUMN old_col')).toThrow(
      'unparsed_schema_lock_target'
    )
  })
})

describe('square brackets in an ALTER TABLE', () => {
  it('does not read an array-default comma as a second subcommand', () => {
    expect(() =>
      requireSchemaLockTarget('ALTER TABLE t ADD COLUMN c bigint[] DEFAULT ARRAY[1, 2]')
    ).not.toThrow()
  })

  it('still catches a second subcommand after an array default', () => {
    expect(() =>
      requireSchemaLockTarget(
        'ALTER TABLE t ADD COLUMN a bigint[] DEFAULT ARRAY[1, 2], ADD COLUMN b TEXT'
      )
    ).toThrow(/unparsed_schema_lock_target/)
  })
})
