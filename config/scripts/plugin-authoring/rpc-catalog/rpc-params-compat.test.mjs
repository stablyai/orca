import { describe, expect, it } from 'vitest'
import { findParamsBreakingChanges } from './rpc-params-compat.mjs'

const object = (properties, extra = {}) => ({ type: 'object', properties, ...extra })
const reasons = (base, head) =>
  findParamsBreakingChanges({ m: base }, { m: head }).map(
    ({ path, reason }) => `${path}: ${reason}`
  )

describe('findParamsBreakingChanges', () => {
  it('flags every way head can reject what base accepted', () => {
    const base = object(
      {
        a: { type: 'string' },
        b: { type: 'number', maximum: 4 },
        c: { enum: ['x', 'y'] },
        d: { anyOf: [{ type: 'number' }, { type: 'null' }] },
        gone: { type: 'string' }
      },
      { required: ['a'] }
    )
    const head = object(
      {
        a: { type: 'string', minLength: 1 },
        b: { type: 'integer', maximum: 3 },
        c: { enum: ['x'] },
        d: { type: 'number' },
        added: { type: 'string' }
      },
      { required: ['a', 'b', 'added'], additionalProperties: false }
    )
    expect(reasons(base, head)).toEqual([
      'params.b: became required',
      'params.added: added as a required field',
      'params.a: minLength tightened from none to 1',
      'params.b: no longer accepts type number',
      'params.c: no longer accepts "y"',
      'params.d (variant 2): no longer accepts type null',
      'params.gone: removed from a strict object, so senders are rejected',
      'params: became strict, so fields it used to ignore are now rejected'
    ])
  })

  it('accepts widening, removed methods only from base, and undeclared base types', () => {
    const base = object(
      { a: { type: 'integer', maximum: 3 }, b: {}, c: { const: 'x' } },
      { required: ['a'] }
    )
    const head = object(
      {
        a: { anyOf: [{ type: 'number' }, { type: 'null' }] },
        b: { type: 'string' },
        c: { enum: ['x', 'y'] },
        n: { type: 'string' }
      },
      { additionalProperties: {} }
    )
    expect(reasons(base, head)).toEqual([])
    expect(findParamsBreakingChanges({}, { added: null })).toEqual([])
    expect(findParamsBreakingChanges({ old: null }, {})).toEqual([
      { method: 'old', path: '', reason: 'method removed' }
    ])
  })

  it('holds params-free methods to the empty object their callers send', () => {
    expect(reasons(null, object({ x: { type: 'string' } }))).toEqual([])
    expect(reasons(null, object({ x: { type: 'string' } }, { required: ['x'] }))).toEqual([
      'params.x: added as a required field'
    ])
  })

  it('terminates on recursive schemas', () => {
    const tree = {
      $defs: { node: object({ children: { type: 'array', items: { $ref: '#/$defs/node' } } }) },
      $ref: '#/$defs/node'
    }
    const narrowed = structuredClone(tree)
    narrowed.$defs.node.properties.children.maxItems = 1
    expect(reasons(tree, tree)).toEqual([])
    expect(reasons(tree, narrowed)).toEqual(['params.children: maxItems tightened from none to 1'])
  })
})

describe('findParamsBreakingChanges across schema shapes', () => {
  const at = (base, head) => reasons(object({ v: base }), object({ v: head }))

  it('compares an endpoint with its inclusivity and an enum against a whole union', () => {
    expect(at({ type: 'number', exclusiveMinimum: 0 }, { type: 'number', minimum: 0 })).toEqual([])
    expect(at({ type: 'number', minimum: 0 }, { type: 'number', exclusiveMinimum: 0 })).toEqual([
      'params.v: lower bound tightened from >=0 to >0'
    ])
    expect(
      at({ type: 'string', enum: ['a', 'b'] }, { anyOf: [{ const: 'a' }, { const: 'b' }] })
    ).toEqual([])
  })

  it('holds tuple positions, intersections and exclusive unions to what base accepted', () => {
    expect(
      at(
        { type: 'array', prefixItems: [{ type: 'string' }], items: false },
        { type: 'array', items: { type: 'number' } }
      )
    ).toEqual(['params.v[0]: no longer accepts type string'])
    expect(
      at({ type: 'string' }, { allOf: [{ type: 'string' }, { type: 'string', minLength: 2 }] })
    ).toEqual(['params.v: minLength tightened from none to 2'])
    expect(at({ type: 'number' }, { oneOf: [{ type: 'number' }, { type: 'number' }] })).toEqual([
      'params.v: now matches more than one exclusive variant, so it is rejected'
    ])
  })

  it('treats a params-free base as accepting any object and compares recursion pairwise', () => {
    expect(reasons(null, object({}, { additionalProperties: false }))).toEqual([
      'params: became strict, so fields it used to ignore are now rejected'
    ])
    const node = object(
      { next: { anyOf: [{ $ref: '#' }, { type: 'null' }] } },
      { required: ['next'] }
    )
    const finite = object(
      {
        next: {
          anyOf: [object({ next: { type: 'null' } }, { required: ['next'] }), { type: 'null' }]
        }
      },
      { required: ['next'] }
    )
    expect(reasons(node, finite)).toContain(
      'params.next (variant 1).next (variant 1): no longer accepts type object'
    )
  })
})
