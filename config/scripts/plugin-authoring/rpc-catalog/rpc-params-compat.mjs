// Params flow client -> host, so the host is the reader: a change breaks an older client exactly when the new
// schema rejects a value the old one accepted (head must accept a superset of base). Same rule as `buf breaking`
// WIRE_JSON, applied to the JSON Schema zod derives from each method's params. Every finding carries a recipe for
// a concrete counterexample (rpc-params-witness.mjs), so the runtime parsers can confirm it.

const SIZE_LOWER = ['minLength', 'minItems', 'minProperties']
const SIZE_UPPER = ['maxLength', 'maxItems', 'maxProperties']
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

// A numeric endpoint with its inclusivity, so `exclusiveMinimum: 0` and `minimum: 0` compare as the same edge.
function numericBound(schema, inclusiveKey, exclusiveKey, tighter) {
  const candidates = []
  if (typeof schema[inclusiveKey] === 'number') {
    candidates.push({ value: schema[inclusiveKey], exclusive: false })
  }
  if (typeof schema[exclusiveKey] === 'number') {
    candidates.push({ value: schema[exclusiveKey], exclusive: true })
  }
  return candidates.reduce(
    (best, bound) =>
      !best || tighter(bound.value, best.value) || (bound.value === best.value && bound.exclusive)
        ? bound
        : best,
    null
  )
}
export const lowerBound = (schema) =>
  numericBound(schema, 'minimum', 'exclusiveMinimum', (a, b) => a > b)
export const upperBound = (schema) =>
  numericBound(schema, 'maximum', 'exclusiveMaximum', (a, b) => a < b)

// Whether head's endpoint excludes some value base's endpoint admits.
const boundTightened = (baseBound, headBound, tighter) =>
  headBound !== null &&
  (baseBound === null ||
    tighter(headBound.value, baseBound.value) ||
    (headBound.value === baseBound.value && headBound.exclusive && !baseBound.exclusive))
const showBound = (bound, below) =>
  bound
    ? `${below ? (bound.exclusive ? '>' : '>=') : bound.exclusive ? '<' : '<='}${bound.value}`
    : 'none'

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
    this.visiting = new Map()
  }

  // Returns the ways head rejects some value base accepted; empty means head widens base.
  compare(baseSchema, headSchema, site) {
    const base = deref(baseSchema, this.baseRoot)
    const head = deref(headSchema, this.headRoot)
    if (!base || typeof base !== 'object' || !head || typeof head !== 'object') {
      return this.compareResolved(base, head, site)
    }
    // Coinductive: a (base node, head node) pair already under comparison is assumed compatible. Nodes are finite,
    // so recursion terminates, and a different head node under the same base ref is still compared.
    let heads = this.visiting.get(base)
    if (heads?.has(head)) {
      return []
    }
    if (!heads) {
      heads = new Set()
      this.visiting.set(base, heads)
    }
    heads.add(head)
    try {
      return this.compareResolved(base, head, site)
    } finally {
      heads.delete(head)
    }
  }

  // The fewest findings among alternatives, or none as soon as one alternative is compatible.
  closest(alternatives) {
    let best = null
    for (const compareOne of alternatives) {
      const found = compareOne()
      if (found.length === 0) {
        return []
      }
      if (!best || found.length < best.length) {
        best = found
      }
    }
    return best ?? []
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
    // An intersection admits only what every member admits, so head accepting one member is enough.
    if (base.allOf) {
      return this.closest(base.allOf.map((member) => () => this.compare(member, head, site)))
    }
    if (head.allOf) {
      return head.allOf.flatMap((member) => this.compare(base, member, site))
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
      // A finite base may be covered value by value across head's alternatives (an enum split into literals).
      const baseValues = allowedValues(base)
      if (baseValues && baseValues.length > 1) {
        return baseValues.flatMap((value) => this.compare({ const: value }, head, site))
      }
      if (!head.oneOf || headBranches.length < 2) {
        return this.closest(headBranches.map((branch) => () => this.compare(base, branch, site)))
      }
      // oneOf rejects a value more than one variant matches; partial overlap is left to the runtime probes.
      const covering = headBranches.filter(
        (branch) => this.compare(base, branch, site).length === 0
      )
      if (covering.length > 1) {
        return [
          finding(site, 'now matches more than one exclusive variant, so it is rejected', {
            kind: 'base'
          })
        ]
      }
      return covering.length === 1
        ? []
        : this.closest(headBranches.map((branch) => () => this.compare(base, branch, site)))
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
              values: lost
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
    const [baseLower, headLower] = [lowerBound(base), lowerBound(head)]
    if (boundTightened(baseLower, headLower, (a, b) => a > b)) {
      found.push(
        finding(
          site,
          `lower bound tightened from ${showBound(baseLower, true)} to ${showBound(headLower, true)}`,
          { kind: 'below', head: headLower }
        )
      )
    }
    const [baseUpper, headUpper] = [upperBound(base), upperBound(head)]
    if (boundTightened(baseUpper, headUpper, (a, b) => a < b)) {
      found.push(
        finding(
          site,
          `upper bound tightened from ${showBound(baseUpper, false)} to ${showBound(headUpper, false)}`,
          { kind: 'above', head: headUpper }
        )
      )
    }
    for (const key of SIZE_LOWER) {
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
    for (const key of SIZE_UPPER) {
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
    // A field head names but base did not: base held it to its catchall, if it declared one. Under strip (no
    // catchall) base's contract never let a client send the field, so naming it now breaks no client built from base.
    if (isPlainSchema(base.additionalProperties) && !isAny(base.additionalProperties)) {
      for (const [name, headProperty] of Object.entries(headProperties)) {
        if (!(name in baseProperties)) {
          found.push(
            ...this.compare(
              base.additionalProperties,
              headProperty,
              child(site, `.${name}`, { prop: name, schema: base.additionalProperties })
            )
          )
        }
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

  // `items` constrains only positions after `prefixItems`, so each fixed position meets its own head constraint.
  compareArray(base, head, site) {
    const found = []
    const headPrefix = head.prefixItems ?? []
    const basePrefix = base.prefixItems ?? []
    const positions = Math.max(headPrefix.length, basePrefix.length)
    for (let index = 0; index < positions; index++) {
      const baseItem = basePrefix[index] ?? base.items ?? true
      const headItem = headPrefix[index] ?? head.items
      if (headItem !== undefined) {
        found.push(
          ...this.compare(
            baseItem,
            headItem,
            child(site, `[${index}]`, { index, schema: baseItem })
          )
        )
      }
    }
    if (head.items !== undefined) {
      const baseItem = base.items ?? true
      found.push(
        ...this.compare(
          baseItem,
          head.items,
          child(site, '[]', { index: positions, schema: baseItem })
        )
      )
    }
    return found
  }
}

// The dispatcher skips validation for a params-free method, so any object its callers sent was accepted.
export const PARAMS_FREE_SCHEMA = { type: 'object', properties: {} }

const isPlainSchema = (value) => value !== null && typeof value === 'object'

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
    const baseRoot = baseSchema ?? PARAMS_FREE_SCHEMA
    const comparison = new SchemaComparison(baseRoot, headSchema)
    for (const found of comparison.compare(baseRoot, headSchema, {
      path: 'params',
      steps: []
    })) {
      breaks.push({ method, ...found })
    }
  }
  return breaks
}
