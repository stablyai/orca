import {
  knowledgeOntologySchema,
  type KnowledgeDefinition,
  type KnowledgeOntology,
  type KnowledgeOntologySource
} from '../../../shared/knowledge/knowledge-ontology'
import type { KnowledgeDiagnostic } from '../../../shared/knowledge/knowledge-record'
import defaultManifest from './knowledge-default.json'
import { knowledgeDigest } from './knowledge-record-codec'
import { parseKnowledgeYaml } from './knowledge-yaml'

export function parseKnowledgeOntology(
  path: string,
  raw: string,
  diagnostics: KnowledgeDiagnostic[]
): KnowledgeOntologySource {
  try {
    const manifest = knowledgeOntologySchema.parse(parseKnowledgeYaml(raw))
    const seen = new Set<string>()
    for (const definition of manifest.definitions) {
      if (seen.has(definition.name)) {
        throw new Error(`Duplicate ontology definition: ${definition.name}`)
      }
      seen.add(definition.name)
      if (new Set(definition.fields.map((field) => field.name)).size !== definition.fields.length) {
        throw new Error(`Duplicate ontology fields: ${definition.name}`)
      }
      for (const field of definition.fields) {
        if (field.values && (field.type !== 'string' || field.values.length === 0)) {
          throw new Error(
            `Field ${definition.name}.${field.name} requires a nonempty string enumeration`
          )
        }
      }
      if (definition.kind === 'page' && (definition.from_types || definition.to_types)) {
        throw new Error(`Page ${definition.name} cannot constrain relationship endpoints`)
      }
    }
    return { path, raw, manifest }
  } catch (error) {
    diagnostics.push({
      path,
      code: 'invalid-ontology',
      message: error instanceof Error ? error.message : String(error)
    })
    return { path, raw, manifest: null }
  }
}

export function defaultKnowledgeOntologySource(): KnowledgeOntologySource {
  return {
    path: 'bundled:knowledge-default',
    raw: JSON.stringify(defaultManifest),
    manifest: knowledgeOntologySchema.parse(defaultManifest)
  }
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonical).join(',')}]`
  }
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(',')}}`
  }
  return JSON.stringify(value)
}

export function resolveKnowledgeOntology(
  sources: KnowledgeOntologySource[],
  diagnostics: KnowledgeDiagnostic[]
): KnowledgeOntology | null {
  const root =
    sources.find((source) => source.path === 'ontology.yaml') ??
    sources.find((source) => source.path === 'bundled:knowledge-default')
  try {
    if (!root?.manifest) {
      throw new Error('Active ontology is invalid; no fallback activated')
    }
    const byName = new Map<string, KnowledgeOntologySource>()
    for (const source of sources) {
      if (source.manifest) {
        if (byName.has(source.manifest.name)) {
          throw new Error(`Ambiguous ontology name: ${source.manifest.name}`)
        }
        byName.set(source.manifest.name, source)
      }
    }
    const get = (name: string) => {
      const source = byName.get(name)
      if (!source?.manifest) {
        throw new Error(`Missing ontology dependency: ${name}`)
      }
      return source.manifest
    }
    const chain = [root.manifest]
    while (chain.at(-1)!.extends) {
      const parent = get(chain.at(-1)!.extends!)
      if (chain.includes(parent) || chain.length >= 8) {
        throw new Error('Ontology inheritance cycle or depth exceeds eight')
      }
      chain.push(parent)
    }
    const borrowed: KnowledgeDefinition[] = []
    for (const borrow of root.manifest.borrow_from ?? []) {
      const donor = get(borrow.ontology)
      for (const [kind, names] of [
        ['page', borrow.types ?? []],
        ['relationship', borrow.relationships ?? []]
      ] as const) {
        for (const name of names) {
          const found = donor.definitions.find(
            (definition) => definition.kind === kind && definition.name === name
          )
          if (!found) {
            throw new Error(`Missing borrowed ${kind}: ${borrow.ontology}.${name}`)
          }
          borrowed.push(found)
        }
      }
    }
    const chosen = new Map<string, KnowledgeDefinition>()
    for (const layer of [
      root.manifest.definitions,
      borrowed,
      ...chain.slice(1).map((manifest) => manifest.definitions)
    ]) {
      for (const definition of layer) {
        const previous = chosen.get(definition.name)
        if (previous && previous.kind !== definition.kind) {
          throw new Error(`Ontology override changes record kind: ${definition.name}`)
        }
        if (!previous) {
          chosen.set(definition.name, definition)
        }
      }
    }
    const definitions = [...chosen.values()].sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0
    )
    if (definitions.length > 500) {
      throw new Error('Effective ontology exceeds 500 definitions')
    }
    for (const definition of definitions) {
      for (const endpoint of [...(definition.from_types ?? []), ...(definition.to_types ?? [])]) {
        if (chosen.get(endpoint)?.kind !== 'page') {
          throw new Error(`Undeclared relationship endpoint type: ${endpoint}`)
        }
      }
    }
    const effective = { name: root.manifest.name, version: root.manifest.version, definitions }
    return {
      ...effective,
      fingerprint: knowledgeDigest(canonical(effective)),
      chain: chain.map((manifest) => `${manifest.name}@${manifest.version}`)
    }
  } catch (error) {
    diagnostics.push({
      path: root?.path ?? 'ontology.yaml',
      code: 'ontology-unavailable',
      message: error instanceof Error ? error.message : String(error)
    })
    return null
  }
}

export function expandKnowledgeTypes(ontology: KnowledgeOntology, query: string): Set<string> {
  const names = new Set([query])
  let changed = true
  while (changed) {
    changed = false
    for (const definition of ontology.definitions.filter((item) => item.kind === 'page')) {
      const connected = [definition.name, ...(definition.aliases ?? [])]
      if (connected.some((name) => names.has(name))) {
        for (const name of connected) {
          if (!names.has(name)) {
            names.add(name)
            changed = true
          }
        }
      }
    }
  }
  return names
}
