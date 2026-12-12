// Turn schema findings into concrete payloads and let the real parsers judge them: a break is confirmed only
// when base's parser accepts the payload and head's rejects it, so a confirmed finding is never a false alarm.
import {
  allowedValues,
  branchesOf,
  deref,
  findParamsBreakingChanges,
  isAny,
  NO_PARAMS_SCHEMA,
  typeSet
} from './rpc-params-compat.mjs'

const FORMAT_SAMPLES = {
  uuid: '00000000-0000-4000-8000-000000000000',
  email: 'a@example.com',
  uri: 'https://example.com/',
  url: 'https://example.com/',
  'date-time': '2026-01-01T00:00:00.000Z',
  date: '2026-01-01',
  time: '00:00:00',
  ipv4: '127.0.0.1',
  ipv6: '::1',
  base64: 'AA=='
}
const PROBE_KEY = '__rpcCompatProbe'
const MAX_DEPTH = 6
// Sizes past what refinements commonly cap (lengths, counts, ranges) when the schema states no bound.
const LARGE_STRING = 1000
const LARGE_ARRAY = 64
const LARGE_NUMBER = 1e9

const preferredType = (types) =>
  ['object', 'string', 'integer', 'number', 'boolean', 'array', 'null'].find((t) => types.has(t))

function numberIn(schema, integer) {
  let low =
    schema.minimum ?? (schema.exclusiveMinimum !== undefined ? schema.exclusiveMinimum + 1 : 0)
  const high =
    schema.maximum ??
    (schema.exclusiveMaximum !== undefined ? schema.exclusiveMaximum - 1 : Infinity)
  if (low > high) {
    low = high
  }
  return integer ? Math.ceil(low) : low
}

function stringOfLength(length) {
  return 'a'.repeat(Math.max(0, length))
}

/** The simplest value `schema` admits, built from the JSON Schema alone; the parser has the final word. */
export function minimalInstance(schema, root, depth = 0) {
  const node = deref(schema, root)
  if (isAny(node) || depth > MAX_DEPTH) {
    return 'x'
  }
  const values = allowedValues(node)
  if (values) {
    return values[0]
  }
  const branches = branchesOf(node)
  if (branches) {
    const nonNull = branches.find((branch) => deref(branch, root)?.type !== 'null') ?? branches[0]
    return minimalInstance(nonNull, root, depth + 1)
  }
  return valueOfType(node, preferredType(typeSet(node) ?? new Set(['object'])), root, depth)
}

function valueOfType(node, type, root, depth) {
  switch (type) {
    case 'object': {
      const object = {}
      for (const name of node.required ?? []) {
        object[name] = minimalInstance(node.properties?.[name] ?? true, root, depth + 1)
      }
      return object
    }
    case 'array': {
      const items = node.prefixItems ?? []
      const length = Math.max(node.minItems ?? 0, items.length)
      return Array.from({ length }, (_, index) =>
        minimalInstance(items[index] ?? node.items ?? true, root, depth + 1)
      )
    }
    case 'string':
      return FORMAT_SAMPLES[node.format] ?? stringOfLength(Math.max(node.minLength ?? 1, 1))
    case 'integer':
      return numberIn(node, true)
    case 'number':
      return numberIn(node, false)
    case 'boolean':
      return false
    default:
      return null
  }
}

// The value a finding claims base accepts and head rejects, at the finding's site.
function offendingValue(witness, schema, root) {
  const node = deref(schema, root)
  switch (witness.kind) {
    case 'type':
      return witness.type === 'number'
        ? numberIn(node, true) + 0.5
        : valueOfType(node, witness.type, root, 0)
    case 'value':
      return witness.value
    case 'outside': {
      const taken = new Set(witness.values.map((value) => JSON.stringify(value)))
      return boundaryCandidates(node, root).find((value) => !taken.has(JSON.stringify(value)))
    }
    case 'below':
      if (witness.key === 'minLength') {
        return stringOfLength(witness.bound - 1)
      }
      if (witness.key === 'minItems') {
        return Array.from({ length: witness.bound - 1 }, () =>
          minimalInstance(node.items ?? true, root)
        )
      }
      return witness.key === 'exclusiveMinimum' ? witness.bound : witness.bound - 1
    case 'above':
      if (witness.key === 'maxLength') {
        return stringOfLength(witness.bound + 1)
      }
      if (witness.key === 'maxItems') {
        return Array.from({ length: witness.bound + 1 }, () =>
          minimalInstance(node.items ?? true, root)
        )
      }
      return witness.key === 'exclusiveMaximum' ? witness.bound : witness.bound + 1
    default:
      return minimalInstance(node, root)
  }
}

/** Build a whole params payload realizing `witness`; undefined when no payload can be constructed. */
export function buildWitness(baseSchema, witness) {
  const root = baseSchema ?? NO_PARAMS_SCHEMA
  if (witness.steps.some((step) => step.opaque)) {
    return undefined
  }
  const place = (node, schema, index) => {
    if (index === witness.steps.length) {
      if (witness.kind === 'extraKey') {
        return { ...(isPlainObject(node) ? node : {}), [PROBE_KEY]: 'x' }
      }
      return witness.kind === 'omit' ? node : offendingValue(witness, schema, root)
    }
    const step = witness.steps[index]
    if (step.variant) {
      return place(minimalInstance(step.variant, root), step.variant, index + 1)
    }
    if (step.prop !== undefined || step.extraKey) {
      const object = isPlainObject(node) ? { ...node } : {}
      const key = step.extraKey ? PROBE_KEY : step.prop
      if (witness.kind === 'omit' && index === witness.steps.length - 1) {
        delete object[key]
        return object
      }
      object[key] = place(object[key] ?? minimalInstance(step.schema, root), step.schema, index + 1)
      return object
    }
    const array = Array.isArray(node) ? [...node] : []
    while (array.length <= step.index) {
      array.push(minimalInstance(step.schema, root))
    }
    array[step.index] = place(array[step.index], step.schema, index + 1)
    return array
  }
  return place(minimalInstance(root, root), root, 0)
}

const isPlainObject = (value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

/** Values worth sending at one site: each admitted constant, each bound, each variant, both booleans. */
export function boundaryCandidates(schema, root, depth = 0) {
  const node = deref(schema, root)
  if (isAny(node) || depth > MAX_DEPTH) {
    return ['x', 1, true, null]
  }
  const values = allowedValues(node)
  if (values) {
    return values
  }
  const branches = branchesOf(node)
  if (branches) {
    return branches.flatMap((branch) => boundaryCandidates(branch, root, depth + 1))
  }
  const out = []
  for (const type of typeSet(node) ?? []) {
    if (type === 'string') {
      out.push(valueOfType(node, 'string', root, depth))
      if (node.minLength === undefined) {
        out.push('')
      }
      if (node.format === undefined) {
        out.push(stringOfLength(node.maxLength ?? LARGE_STRING))
      }
    } else if (type === 'integer' || type === 'number') {
      out.push(numberIn(node, type === 'integer'))
      out.push(node.maximum ?? LARGE_NUMBER)
      if (type === 'number') {
        out.push(numberIn(node, true) + 0.5)
      }
      if (node.minimum === undefined && node.exclusiveMinimum === undefined) {
        out.push(-1)
      }
    } else if (type === 'boolean') {
      out.push(false, true)
    } else if (type === 'array') {
      const item = minimalInstance(node.items ?? true, root, depth + 1)
      out.push(valueOfType(node, 'array', root, depth))
      out.push(Array.from({ length: node.maxItems ?? LARGE_ARRAY }, () => item))
    } else {
      out.push(valueOfType(node, type, root, depth))
    }
  }
  return out
}

/**
 * Payloads base's contract admits, one boundary value at a time at every property reachable through required
 * and optional fields. Differential runs of these expose narrowing JSON Schema cannot see (refine, transform).
 */
export function boundaryPayloads(baseSchema, limit = 300) {
  const root = baseSchema ?? NO_PARAMS_SCHEMA
  const minimal = minimalInstance(root, root)
  const payloads = [minimal]
  const visit = (schema, steps, depth) => {
    const node = deref(schema, root)
    if (payloads.length >= limit || depth > 3 || !node || node === true) {
      return
    }
    for (const [name, property] of Object.entries(node.properties ?? {})) {
      const propertySteps = [...steps, { prop: name, schema: property }]
      for (const value of boundaryCandidates(property, root)) {
        if (payloads.length >= limit) {
          return
        }
        payloads.push(buildWitness(root, { steps: propertySteps, kind: 'value', value }))
      }
      visit(property, propertySteps, depth + 1)
    }
  }
  visit(root, [], 0)
  return payloads.filter((payload) => payload !== undefined)
}

/**
 * Judge schema findings with the real parsers and look for narrowing the schemas hide.
 * A contract is `{ schemas, accepts }` from loadRpcParamsContract. `releases` decide whether a break reaches
 * clients that already shipped: a payload some release host accepts is one that release's clients may send.
 * With no releases every break counts as shipped.
 */
export function judgeParamsCompatibility(base, head, releases = []) {
  const shipped = (method, payload) =>
    releases.length === 0 ||
    releases.some(
      (release) =>
        method in release.schemas && (payload === undefined || release.accepts(method, payload).ok)
    )
  const confirmed = []
  const unverified = []
  for (const found of findParamsBreakingChanges(base.schemas, head.schemas)) {
    if (!found.witness) {
      confirmed.push({ ...found, shipped: shipped(found.method) })
      continue
    }
    const payload = buildWitness(base.schemas[found.method], found.witness)
    const { witness: _recipe, ...report } = found
    if (payload === undefined) {
      unverified.push({ ...report, why: 'no counterexample can be built for this site' })
      continue
    }
    const before = base.accepts(found.method, payload)
    const after = head.accepts(found.method, payload)
    if (before.ok && !after.ok) {
      confirmed.push({
        ...report,
        payload,
        issue: after.issue,
        shipped: shipped(found.method, payload)
      })
    } else {
      unverified.push({
        ...report,
        payload,
        why: before.ok
          ? 'head still accepts the counterexample'
          : `base rejects it too (${before.issue})`
      })
    }
  }
  const failing = new Set(confirmed.map(({ method }) => method))
  const runtimeOnly = []
  for (const [method, baseSchema] of Object.entries(base.schemas)) {
    if (!(method in head.schemas) || failing.has(method)) {
      continue
    }
    for (const payload of boundaryPayloads(baseSchema)) {
      const after = head.accepts(method, payload)
      if (!after.ok && base.accepts(method, payload).ok) {
        runtimeOnly.push({ method, payload, issue: after.issue, shipped: shipped(method, payload) })
        break
      }
    }
  }
  return { confirmed, unverified, runtimeOnly }
}
