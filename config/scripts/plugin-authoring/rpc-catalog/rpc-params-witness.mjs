// Turn schema findings into concrete payloads and let the real parsers judge them: a break is confirmed only
// when base's parser accepts the payload and head's rejects it, so a confirmed finding is never a false alarm.
import {
  allowedValues,
  branchesOf,
  deref,
  findParamsBreakingChanges,
  isAny,
  lowerBound,
  PARAMS_FREE_SCHEMA,
  typeSet,
  upperBound
} from './rpc-params-compat.mjs'
import { sampleStringsForPattern } from './rpc-params-regex-samples.mjs'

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

// Strings base admits at a string site: pattern samples (shortest, longest, each alternative) or a plain fill.
function stringSamples(node) {
  const fill = FORMAT_SAMPLES[node.format] ?? stringOfLength(Math.max(node.minLength ?? 1, 1))
  if (typeof node.pattern !== 'string') {
    return [fill]
  }
  const fits = (sample) =>
    sample.length >= (node.minLength ?? 0) && sample.length <= (node.maxLength ?? Infinity)
  const samples = sampleStringsForPattern(node.pattern).filter(fits)
  return samples.length > 0 ? samples : [fill]
}

// Numbers inside base's interval that head's tighter endpoint excludes: the endpoint itself when head excludes
// it, else a step past it, else the midpoint toward base's own endpoint.
function numbersBeyond(headBound, baseBound, direction) {
  const candidates = []
  if (headBound.exclusive) {
    candidates.push(headBound.value)
  }
  candidates.push(headBound.value - direction)
  if (baseBound) {
    candidates.push((headBound.value + baseBound.value) / 2)
  }
  candidates.push(headBound.value - direction / 2)
  return candidates
}

// Returned by instanceOf when a value would re-enter a $ref already being built and no alternative stops it.
const CYCLE = Symbol('cycle')

/** The simplest value `schema` admits, built from the JSON Schema alone; the parser has the final word. */
export function minimalInstance(schema, root, depth = 0) {
  const value = instanceOf(schema, root, depth, new Set())
  return value === CYCLE ? 'x' : value
}

function instanceOf(schema, root, depth, refs) {
  const ref = schema?.$ref
  if (ref !== undefined && refs.has(ref)) {
    return CYCLE
  }
  const inside = ref === undefined ? refs : new Set(refs).add(ref)
  const node = mergeAllOf(deref(schema, root), root)
  if (isAny(node) || depth > MAX_DEPTH) {
    return 'x'
  }
  const values = allowedValues(node)
  if (values) {
    return values[0]
  }
  const branches = branchesOf(node)
  if (branches) {
    const isNull = (branch) => deref(branch, root)?.type === 'null'
    for (const branch of [...branches.filter((b) => !isNull(b)), ...branches.filter(isNull)]) {
      const value = instanceOf(branch, root, depth + 1, inside)
      if (value !== CYCLE) {
        return value
      }
    }
    return CYCLE
  }
  return valueOfType(node, preferredType(typeSet(node) ?? new Set(['object'])), root, depth, inside)
}

// An intersection's members folded into one schema, keeping the tighter bound where members both set one.
function mergeAllOf(node, root) {
  if (!node?.allOf) {
    return node
  }
  const { allOf, ...rest } = node
  return [rest, ...allOf.map((member) => mergeAllOf(deref(member, root), root))].reduce(
    (merged, member) => {
      if (!member || member === true) {
        return merged
      }
      const out = { ...merged, ...member }
      for (const key of ['minimum', 'minLength', 'minItems']) {
        if (merged[key] !== undefined && member[key] !== undefined) {
          out[key] = Math.max(merged[key], member[key])
        }
      }
      for (const key of ['maximum', 'maxLength', 'maxItems']) {
        if (merged[key] !== undefined && member[key] !== undefined) {
          out[key] = Math.min(merged[key], member[key])
        }
      }
      out.properties = { ...merged.properties, ...member.properties }
      out.required = [...new Set([...(merged.required ?? []), ...(member.required ?? [])])]
      return out
    },
    {}
  )
}

function sampleOfType(node, type, root, depth) {
  const value = valueOfType(node, type, root, depth, new Set())
  return value === CYCLE ? 'x' : value
}

function valueOfType(node, type, root, depth, refs) {
  switch (type) {
    case 'object': {
      const object = {}
      for (const name of node.required ?? []) {
        const value = instanceOf(node.properties?.[name] ?? true, root, depth + 1, refs)
        if (value === CYCLE) {
          return CYCLE
        }
        object[name] = value
      }
      return object
    }
    case 'array': {
      const items = node.prefixItems ?? []
      const length = Math.max(node.minItems ?? 0, items.length)
      const array = Array.from({ length }, (_, index) =>
        instanceOf(items[index] ?? node.items ?? true, root, depth + 1, refs)
      )
      return array.includes(CYCLE) ? CYCLE : array
    }
    case 'string':
      return stringSamples(node)[0]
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

// Values a finding claims base accepts and head rejects at the finding's site; the parsers pick the real one.
function offendingValues(witness, schema, root) {
  const node = mergeAllOf(deref(schema, root), root)
  const items = () => minimalInstance(node.items ?? true, root)
  switch (witness.kind) {
    case 'type':
      return [
        witness.type === 'number'
          ? numberIn(node, true) + 0.5
          : sampleOfType(node, witness.type, root, 0)
      ]
    case 'value':
      return witness.values ?? [witness.value]
    case 'outside': {
      const taken = new Set(witness.values.map((value) => JSON.stringify(value)))
      return boundaryCandidates(node, root).filter((value) => !taken.has(JSON.stringify(value)))
    }
    case 'below':
      if (witness.key === 'minLength') {
        return [stringOfLength(witness.bound - 1)]
      }
      if (witness.key === 'minItems') {
        return [Array.from({ length: witness.bound - 1 }, items)]
      }
      return witness.head ? numbersBeyond(witness.head, lowerBound(node), 1) : []
    case 'above':
      if (witness.key === 'maxLength') {
        return [stringOfLength(witness.bound + 1)]
      }
      if (witness.key === 'maxItems') {
        return [Array.from({ length: witness.bound + 1 }, items)]
      }
      return witness.head ? numbersBeyond(witness.head, upperBound(node), -1) : []
    default:
      return [minimalInstance(node, root), ...boundaryCandidates(node, root)]
  }
}

/**
 * Whole params payloads realizing `witness`, most specific first; empty when none can be constructed. Fields the
 * witness does not touch start from `seed` when given (a value a release admits), else from base's minimal value.
 */
export function buildWitnesses(baseSchema, witness, seed) {
  const root = baseSchema ?? PARAMS_FREE_SCHEMA
  if (witness.steps.some((step) => step.opaque)) {
    return []
  }
  const leafSchema = witness.steps.reduce(
    (schema, step) => step.variant ?? step.schema ?? schema,
    root
  )
  const leaves =
    witness.kind === 'extraKey' || witness.kind === 'omit'
      ? [undefined]
      : offendingValues(witness, leafSchema, root)
  return leaves.map((leaf) => placeWitness(root, witness, leaf, seed))
}

/** The first payload realizing `witness`, or undefined. */
export const buildWitness = (baseSchema, witness) => buildWitnesses(baseSchema, witness)[0]

function placeWitness(root, witness, leaf, seed) {
  const place = (node, schema, index) => {
    if (index === witness.steps.length) {
      if (witness.kind === 'extraKey') {
        return { ...(isPlainObject(node) ? node : {}), [PROBE_KEY]: 'x' }
      }
      return witness.kind === 'omit' ? node : leaf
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
  return place(seed ?? minimalInstance(root, root), root, 0)
}

const isPlainObject = (value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

/** Values worth sending at one site: each admitted constant, each bound, each variant, both booleans. */
export function boundaryCandidates(schema, root, depth = 0) {
  const node = mergeAllOf(deref(schema, root), root)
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
  const types = typeSet(node) ?? new Set()
  for (const type of types) {
    if (type === 'string') {
      out.push(...stringSamples(node))
      if (node.pattern === undefined && node.minLength === undefined) {
        out.push('')
      }
      if (node.pattern === undefined && node.format === undefined) {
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
      out.push(sampleOfType(node, 'array', root, depth))
      out.push(Array.from({ length: node.maxItems ?? LARGE_ARRAY }, () => item))
    } else {
      out.push(sampleOfType(node, type, root, depth))
    }
  }
  // Values of types the schema does not declare: lenient parsers (preprocess, catch) accept and drop them, and a
  // later parser rejecting one is a break the schemas cannot show.
  const declared = (value) =>
    [...typeSet({ const: value })].some(
      (type) => types.has(type) || (type === 'integer' && types.has('number'))
    )
  if (types.size > 0) {
    out.push(...[1, 'x', true, null].filter((value) => !declared(value)))
  }
  return out
}

/**
 * Payloads base's contract admits, one boundary value at a time at every property reachable through required
 * and optional fields. Differential runs of these expose narrowing JSON Schema cannot see (refine, transform).
 */
export function boundaryPayloads(baseSchema, limit = 300) {
  const root = baseSchema ?? PARAMS_FREE_SCHEMA
  const minimal = minimalInstance(root, root)
  const payloads = [minimal]
  const visit = (schema, steps, depth) => {
    const node = deref(schema, root)
    if (payloads.length >= limit || depth > 3 || !node || node === true) {
      return
    }
    // Object alternatives hide their fields from the walk unless each variant is entered on its own.
    const branches = branchesOf(node)
    if (branches && branches.length > 1) {
      for (const branch of branches) {
        visit(branch, [...steps, { variant: branch }], depth)
      }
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
  // Among payloads base accepts and head rejects, the first a shipped release also accepts, else the first.
  const strongest = (method, payloads) => {
    let best = null
    let refusal = null
    for (const payload of payloads) {
      const before = base.accepts(method, payload)
      const after = before.ok ? head.accepts(method, payload) : null
      if (before.ok && !after.ok) {
        const candidate = { payload, issue: after.issue, shipped: shipped(method, payload) }
        best ??= candidate
        if (candidate.shipped) {
          return candidate
        }
      } else {
        refusal ??= {
          payload,
          why: before.ok
            ? 'head still accepts the counterexample'
            : `base rejects it too (${before.issue})`
        }
      }
    }
    return best ?? { refused: refusal }
  }
  const confirmed = []
  const unverified = []
  for (const found of findParamsBreakingChanges(base.schemas, head.schemas)) {
    if (!found.witness) {
      confirmed.push({ ...found, shipped: shipped(found.method) })
      continue
    }
    // Siblings from base's minimal value may be ones no release sends, so also seed them from each release.
    const seeds = releases
      .map((release) => release.schemas[found.method])
      .filter((schema) => schema && typeof schema === 'object')
      .map((schema) => minimalInstance(schema, schema))
    const payloads = [undefined, ...seeds].flatMap((seed) =>
      buildWitnesses(base.schemas[found.method], found.witness, seed)
    )
    const { witness: _recipe, ...report } = found
    if (payloads.length === 0) {
      unverified.push({ ...report, why: 'no counterexample can be built for this site' })
      continue
    }
    const verdict = strongest(found.method, payloads)
    if (verdict.refused) {
      unverified.push({ ...report, ...verdict.refused })
    } else {
      confirmed.push({ ...report, ...verdict })
    }
  }
  // Methods already failing on a shipped break need no more probing; an unshipped one still might hide one.
  const failing = new Set(confirmed.filter((found) => found.shipped).map(({ method }) => method))
  const runtimeOnly = []
  for (const [method, baseSchema] of Object.entries(base.schemas)) {
    if (!(method in head.schemas) || failing.has(method)) {
      continue
    }
    // Head's own bounds find values head newly rejects inside base's range (an overlapping oneOf, a new gap).
    const headSchema = head.schemas[method]
    const probes = boundaryPayloads(baseSchema)
    if (JSON.stringify(headSchema) !== JSON.stringify(baseSchema)) {
      probes.push(...boundaryPayloads(headSchema))
    }
    const verdict = strongest(method, probes)
    if (!verdict.refused) {
      runtimeOnly.push({ method, ...verdict })
    }
  }
  return { confirmed, unverified, runtimeOnly }
}
