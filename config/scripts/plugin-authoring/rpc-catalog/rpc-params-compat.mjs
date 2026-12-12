// Params flow client -> host, so the host is the reader: a change breaks an older client exactly when the new
// schema rejects a value the old one accepted (head must accept a superset of base). Same rule as `buf breaking`
// WIRE_JSON, applied to the JSON Schema zod derives from each method's params. Every finding carries a recipe for
// a concrete counterexample (rpc-params-witness.mjs), so the runtime parsers can confirm it.

const NUMERIC_LOWER = ['minimum', 'exclusiveMinimum', 'minLength', 'minItems', 'minProperties']
const NUMERIC_UPPER = ['maximum', 'exclusiveMaximum', 'maxLength', 'maxItems', 'maxProperties']
const EXACT = ['pattern', 'format', 'multipleOf']

const isAnnotation = (key) =>
  ['$schema', '$id', 'title', 'description', 'default', 'examples', 'deprecated', 'id'].includes(
    key
  )
export const isAny = (schema) =>
  schema === true ||
  (schema && typeof schema === 'object' && Object.keys(schema).every(isAnnotation))

export function typeSet(schema) {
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

export function allowedValues(schema) {
  if (schema.const !== undefined) {
    return [schema.const]
  }
  return schema.enum ?? null
}

export const branchesOf = (schema) => schema.anyOf ?? schema.oneOf ?? null

export function deref(schema, root) {
  let current = schema
  while (current && typeof current === 'object' && typeof current.$ref === 'string') {
    current =
      current.$ref === '#' ? root : (root.$defs?.[current.$ref.replace(/^#\/\$defs\//, '')] ?? true)
  }
  return current
}

// A site is where a finding sits: its display path and the steps a counterexample builder walks to reach it.
const child = (site, label, step) => ({ path: site.path + label, steps: [...site.steps, step] })
const finding = (site, reason, witness) => ({
  path: site.path,
  reason,
  witness: { steps: site.steps, ...witness }
})

class SchemaComparison {
  constructor(baseRoot, headRoot) {
    this.baseRoot = baseRoot
    this.headRoot = headRoot
    this.visiting = new Set()
  }

  // Returns the ways head rejects some value base accepted; empty means head widens base.
  compare(baseSchema, headSchema, site) {
    // Coinductive: a ref pair already under comparison is assumed compatible, which terminates recursive schemas.
    const cycleKey = `${baseSchema?.$ref}|${headSchema?.$ref}`
    if (baseSchema?.$ref || headSchema?.$ref) {
      if (this.visiting.has(cycleKey)) {
        return []
      }
      this.visiting.add(cycleKey)
    }
    try {
      return this.compareResolved(
        deref(baseSchema, this.baseRoot),
        deref(headSchema, this.headRoot),
        site
      )
    } finally {
      this.visiting.delete(cycleKey)
    }
  }

  compareResolved(base, head, site) {
    if (isAny(head) || base === false || base?.not !== undefined) {
      return []
    }
    if (head === false || head?.not !== undefined) {
      return [finding(site, 'now rejects every value', { kind: 'base' })]
    }
    // {} is an undeclared wire type (a transform or custom), not a promise to accept anything: nothing to hold head to.
    if (isAny(base)) {
      return []
    }
    const baseBranches = branchesOf(base)
    if (baseBranches) {
      return baseBranches.flatMap((branch, index) =>
        this.compare(
          branch,
          head,
          baseBranches.length > 1
            ? {
                path: `${site.path} (variant ${index + 1})`,
                steps: [...site.steps, { variant: branch }]
              }
            : site
        )
      )
    }
    const headBranches = branchesOf(head)
    if (headBranches) {
      let closest = null
      for (const branch of headBranches) {
        const found = this.compare(base, branch, site)
        if (found.length === 0) {
          return []
        }
        if (!closest || found.length < closest.length) {
          closest = found
        }
      }
      return closest
    }
    return this.compareSingle(base, head, site)
  }

  compareSingle(base, head, site) {
    const found = []
    const baseTypes = typeSet(base)
    const headTypes = typeSet(head)
    if (headTypes && baseTypes) {
      const lost = [...baseTypes].filter((type) => !typeAccepts(headTypes, type))
      if (lost.length > 0) {
        return [
          finding(site, `no longer accepts type ${lost.join(', ')}`, {
            kind: 'type',
            type: lost[0]
          })
        ]
      }
    }
    const headValues = allowedValues(head)
    if (headValues) {
      const baseValues = allowedValues(base)
      const headKeys = new Set(headValues.map((value) => JSON.stringify(value)))
      if (baseValues) {
        const lost = baseValues.filter((value) => !headKeys.has(JSON.stringify(value)))
        if (lost.length > 0) {
          found.push(
            finding(site, `no longer accepts ${lost.map((v) => JSON.stringify(v)).join(', ')}`, {
              kind: 'value',
              value: lost[0]
            })
          )
        }
      } else {
        found.push(
          finding(site, `narrowed to only ${headValues.map((v) => JSON.stringify(v)).join(', ')}`, {
            kind: 'outside',
            values: headValues
          })
        )
      }
    }
    for (const key of NUMERIC_LOWER) {
      if (head[key] !== undefined && !(base[key] !== undefined && base[key] >= head[key])) {
        found.push(
          finding(site, `${key} tightened from ${base[key] ?? 'none'} to ${head[key]}`, {
            kind: 'below',
            key,
            bound: head[key]
          })
        )
      }
    }
    for (const key of NUMERIC_UPPER) {
      if (head[key] !== undefined && !(base[key] !== undefined && base[key] <= head[key])) {
        found.push(
          finding(site, `${key} tightened from ${base[key] ?? 'none'} to ${head[key]}`, {
            kind: 'above',
            key,
            bound: head[key]
          })
        )
      }
    }
    for (const key of EXACT) {
      if (head[key] !== undefined && head[key] !== base[key]) {
        found.push(
          finding(site, `${key} changed from ${base[key] ?? 'none'} to ${head[key]}`, {
            kind: 'base'
          })
        )
      }
    }
    found.push(...this.compareObject(base, head, site), ...this.compareArray(base, head, site))
    return found
  }

  compareObject(base, head, site) {
    if (
      !head.properties &&
      head.additionalProperties === undefined &&
      !head.required &&
      !head.propertyNames
    ) {
      return []
    }
    const found = []
    const baseProperties = base.properties ?? {}
    const headProperties = head.properties ?? {}
    const baseRequired = new Set(base.required ?? [])
    const propertySite = (name) =>
      child(site, `.${name}`, { prop: name, schema: baseProperties[name] ?? true })
    for (const name of head.required ?? []) {
      if (!baseRequired.has(name)) {
        found.push(
          finding(
            propertySite(name),
            name in baseProperties ? 'became required' : 'added as a required field',
            { kind: 'omit' }
          )
        )
      }
    }
    for (const [name, baseProperty] of Object.entries(baseProperties)) {
      if (name in headProperties) {
        found.push(...this.compare(baseProperty, headProperties[name], propertySite(name)))
      } else if (head.additionalProperties === false) {
        found.push(
          finding(propertySite(name), 'removed from a strict object, so senders are rejected', {
            kind: 'base'
          })
        )
      } else if (head.additionalProperties !== undefined) {
        found.push(...this.compare(baseProperty, head.additionalProperties, propertySite(name)))
      }
    }
    // Fields base never named were rejected (strict) or carried no contract (strip), so only strict->rest matters.
    const extraSite = child(site, '[*]', {
      extraKey: true,
      schema: base.additionalProperties ?? true
    })
    if (head.additionalProperties === false && base.additionalProperties !== false) {
      found.push(
        finding(site, 'became strict, so fields it used to ignore are now rejected', {
          kind: 'extraKey'
        })
      )
    } else if (head.additionalProperties !== undefined && base.additionalProperties !== false) {
      found.push(
        ...this.compare(base.additionalProperties ?? true, head.additionalProperties, extraSite)
      )
    }
    if (head.propertyNames) {
      found.push(
        ...this.compare(base.propertyNames ?? true, head.propertyNames, {
          path: `${site.path}{key}`,
          steps: [...site.steps, { opaque: true }]
        })
      )
    }
    return found
  }

  compareArray(base, head, site) {
    const found = []
    const headPrefix = head.prefixItems ?? []
    const basePrefix = base.prefixItems ?? []
    headPrefix.forEach((item, index) => {
      const baseItem = basePrefix[index] ?? base.items ?? true
      found.push(
        ...this.compare(baseItem, item, child(site, `[${index}]`, { index, schema: baseItem }))
      )
    })
    if (head.items !== undefined) {
      const baseItem = base.items ?? true
      found.push(
        ...this.compare(
          baseItem,
          head.items,
          child(site, '[]', { index: basePrefix.length, schema: baseItem })
        )
      )
    }
    return found
  }
}

// The dispatcher parses absent params as {}, which is all a no-params method's callers send.
export const NO_PARAMS_SCHEMA = { type: 'object', properties: {}, additionalProperties: false }

/**
 * @param {Record<string, object | null>} base method -> params JSON Schema (null: method takes no params)
 * @param {Record<string, object | null>} head same shape, from the change under review
 * @returns {{ method: string, path: string, reason: string, witness?: object }[]}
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
    const comparison = new SchemaComparison(baseSchema ?? {}, headSchema)
    for (const found of comparison.compare(baseSchema ?? NO_PARAMS_SCHEMA, headSchema, {
      path: 'params',
      steps: []
    })) {
      breaks.push({ method, ...found })
    }
  }
  return breaks
}
