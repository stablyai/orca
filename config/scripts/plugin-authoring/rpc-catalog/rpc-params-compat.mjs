// Params flow client -> host, so the host is the reader: a change breaks an older client exactly when the new
// schema rejects a value the old one accepted (head must accept a superset of base). Same rule as `buf breaking`
// WIRE_JSON, applied to the JSON Schema zod derives from each method's params.

const NUMERIC_LOWER = ['minimum', 'exclusiveMinimum', 'minLength', 'minItems', 'minProperties']
const NUMERIC_UPPER = ['maximum', 'exclusiveMaximum', 'maxLength', 'maxItems', 'maxProperties']
const EXACT = ['pattern', 'format', 'multipleOf']

const isAny = (schema) =>
  schema === true ||
  (schema && typeof schema === 'object' && Object.keys(schema).every(isAnnotation))
const isAnnotation = (key) =>
  ['$schema', '$id', 'title', 'description', 'default', 'examples', 'deprecated', 'id'].includes(
    key
  )

function typeSet(schema) {
  if (schema.type !== undefined) {
    return new Set([schema.type].flat())
  }
  if (schema.const !== undefined) {
    return new Set([jsonType(schema.const)])
  }
  if (schema.enum) {
    return new Set(schema.enum.map(jsonType))
  }
  return null
}

function jsonType(value) {
  if (value === null) {
    return 'null'
  }
  if (Array.isArray(value)) {
    return 'array'
  }
  return Number.isInteger(value) ? 'integer' : typeof value
}

const typeAccepts = (types, type) => types.has(type) || (type === 'integer' && types.has('number'))

function allowedValues(schema) {
  if (schema.const !== undefined) {
    return [schema.const]
  }
  return schema.enum ?? null
}

const branchesOf = (schema) => schema.anyOf ?? schema.oneOf ?? null

class SchemaComparison {
  constructor(baseRoot, headRoot) {
    this.baseRoot = baseRoot
    this.headRoot = headRoot
    this.visiting = new Set()
  }

  deref(schema, root) {
    let current = schema
    while (current && typeof current === 'object' && typeof current.$ref === 'string') {
      current =
        current.$ref === '#'
          ? root
          : (root.$defs?.[current.$ref.replace(/^#\/\$defs\//, '')] ?? true)
    }
    return current
  }

  // Returns the reasons head rejects some value base accepted; empty means head widens base.
  compare(baseSchema, headSchema, at) {
    // Coinductive: a ref pair already under comparison is assumed compatible, which terminates recursive schemas.
    const cycleKey = `${baseSchema?.$ref}|${headSchema?.$ref}`
    if (baseSchema?.$ref || headSchema?.$ref) {
      if (this.visiting.has(cycleKey)) {
        return []
      }
      this.visiting.add(cycleKey)
    }
    const base = this.deref(baseSchema, this.baseRoot)
    const head = this.deref(headSchema, this.headRoot)
    try {
      return this.compareResolved(base, head, at)
    } finally {
      this.visiting.delete(cycleKey)
    }
  }

  compareResolved(base, head, at) {
    if (isAny(head) || base === false || base?.not !== undefined) {
      return []
    }
    if (head === false || head?.not !== undefined) {
      return [{ path: at, reason: 'now rejects every value' }]
    }
    // {} is an undeclared wire type (a transform or custom), not a promise to accept anything: nothing to hold head to.
    if (isAny(base)) {
      return []
    }
    const baseBranches = branchesOf(base)
    if (baseBranches) {
      return baseBranches.flatMap((branch, index) =>
        this.compare(branch, head, baseBranches.length > 1 ? `${at} (variant ${index + 1})` : at)
      )
    }
    const headBranches = branchesOf(head)
    if (headBranches) {
      let closest = null
      for (const branch of headBranches) {
        const reasons = this.compare(base, branch, at)
        if (reasons.length === 0) {
          return []
        }
        if (!closest || reasons.length < closest.length) {
          closest = reasons
        }
      }
      return closest
    }
    return this.compareSingle(base, head, at)
  }

  compareSingle(base, head, at) {
    const reasons = []
    const baseTypes = typeSet(base)
    const headTypes = typeSet(head)
    if (headTypes) {
      const lost = baseTypes
        ? [...baseTypes].filter((type) => !typeAccepts(headTypes, type))
        : ['any']
      if (lost.length > 0) {
        reasons.push({ path: at, reason: `no longer accepts type ${lost.join(', ')}` })
        return reasons
      }
    }
    const headValues = allowedValues(head)
    if (headValues) {
      const baseValues = allowedValues(base)
      const headKeys = new Set(headValues.map((value) => JSON.stringify(value)))
      const lost = baseValues
        ? baseValues.filter((value) => !headKeys.has(JSON.stringify(value)))
        : ['(any value)']
      if (lost.length > 0) {
        reasons.push({
          path: at,
          reason: `no longer accepts ${lost.map((v) => JSON.stringify(v)).join(', ')}`
        })
      }
    }
    for (const key of NUMERIC_LOWER) {
      if (head[key] !== undefined && !(base[key] !== undefined && base[key] >= head[key])) {
        reasons.push({
          path: at,
          reason: `${key} tightened from ${base[key] ?? 'none'} to ${head[key]}`
        })
      }
    }
    for (const key of NUMERIC_UPPER) {
      if (head[key] !== undefined && !(base[key] !== undefined && base[key] <= head[key])) {
        reasons.push({
          path: at,
          reason: `${key} tightened from ${base[key] ?? 'none'} to ${head[key]}`
        })
      }
    }
    for (const key of EXACT) {
      if (head[key] !== undefined && head[key] !== base[key]) {
        reasons.push({
          path: at,
          reason: `${key} changed from ${base[key] ?? 'none'} to ${head[key]}`
        })
      }
    }
    reasons.push(...this.compareObject(base, head, at), ...this.compareArray(base, head, at))
    return reasons
  }

  compareObject(base, head, at) {
    if (
      !head.properties &&
      head.additionalProperties === undefined &&
      !head.required &&
      !head.propertyNames
    ) {
      return []
    }
    const reasons = []
    const baseProperties = base.properties ?? {}
    const headProperties = head.properties ?? {}
    const baseRequired = new Set(base.required ?? [])
    for (const name of head.required ?? []) {
      if (!baseRequired.has(name)) {
        reasons.push({
          path: `${at}.${name}`,
          reason: name in baseProperties ? 'became required' : 'added as a required field'
        })
      }
    }
    for (const [name, baseProperty] of Object.entries(baseProperties)) {
      if (name in headProperties) {
        reasons.push(...this.compare(baseProperty, headProperties[name], `${at}.${name}`))
      } else if (head.additionalProperties === false) {
        reasons.push({
          path: `${at}.${name}`,
          reason: 'removed from a strict object, so senders are rejected'
        })
      } else if (head.additionalProperties !== undefined) {
        reasons.push(...this.compare(baseProperty, head.additionalProperties, `${at}.${name}`))
      }
    }
    // Fields base never named were rejected (strict) or carried no contract (strip), so only strict->rest matters.
    if (head.additionalProperties === false && base.additionalProperties !== false) {
      reasons.push({
        path: at,
        reason: 'became strict, so fields it used to ignore are now rejected'
      })
    } else if (head.additionalProperties !== undefined && base.additionalProperties !== false) {
      reasons.push(
        ...this.compare(base.additionalProperties ?? true, head.additionalProperties, `${at}[*]`)
      )
    }
    if (head.propertyNames) {
      reasons.push(...this.compare(base.propertyNames ?? true, head.propertyNames, `${at}{key}`))
    }
    return reasons
  }

  compareArray(base, head, at) {
    const reasons = []
    const headPrefix = head.prefixItems ?? []
    const basePrefix = base.prefixItems ?? []
    headPrefix.forEach((item, index) => {
      reasons.push(
        ...this.compare(basePrefix[index] ?? base.items ?? true, item, `${at}[${index}]`)
      )
    })
    if (head.items !== undefined) {
      reasons.push(...this.compare(base.items ?? true, head.items, `${at}[]`))
    }
    return reasons
  }
}

/**
 * @param {Record<string, object | null>} base method -> params JSON Schema (null: method takes no params)
 * @param {Record<string, object | null>} head same shape, from the change under review
 * @returns {{ method: string, path: string, reason: string }[]}
 */
export function findParamsBreakingChanges(base, head) {
  const breaks = []
  for (const [method, baseSchema] of Object.entries(base)) {
    if (!(method in head)) {
      breaks.push({ method, path: '', reason: 'method removed' })
      continue
    }
    const headSchema = head[method]
    if (headSchema === null) {
      continue
    }
    // The dispatcher parses absent params as {}, which is all a no-params method's callers send.
    const effectiveBase = baseSchema ?? {
      type: 'object',
      properties: {},
      additionalProperties: false
    }
    const comparison = new SchemaComparison(baseSchema ?? {}, headSchema)
    for (const found of comparison.compare(effectiveBase, headSchema, 'params')) {
      breaks.push({ method, ...found })
    }
  }
  return breaks
}
