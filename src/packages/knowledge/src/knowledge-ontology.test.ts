import { expect, it } from 'vitest'
import {
  defaultKnowledgeOntologySource,
  expandKnowledgeTypes,
  parseKnowledgeOntology,
  resolveKnowledgeOntology
} from './knowledge-ontology'
import type { KnowledgeDiagnostic } from '../../../shared/knowledge/knowledge-record'

it('replaces complete definitions and treats transitive aliases as query equivalence only', () => {
  const diagnostics: KnowledgeDiagnostic[] = []
  const extension = parseKnowledgeOntology(
    'ontology.yaml',
    `format: knowledge-ontology-v1
name: research
version: 1.0.0
extends: knowledge-default
definitions:
  - name: person
    kind: page
    primitive: entity
    directory: researchers/
    aliases: [researcher]
    fields:
      - {name: specialty, type: string, required: true}
  - name: investigator
    kind: page
    primitive: entity
    directory: investigators/
    aliases: [researcher]
`,
    diagnostics
  )
  const result = resolveKnowledgeOntology(
    [defaultKnowledgeOntologySource(), extension],
    diagnostics
  )
  expect(diagnostics).toEqual([])
  expect(result?.definitions.find((definition) => definition.name === 'person')?.fields).toEqual([
    { name: 'specialty', type: 'string', required: true }
  ])
  expect(result && [...expandKnowledgeTypes(result, 'investigator')].sort()).toEqual([
    'investigator',
    'person',
    'researcher'
  ])
  expect(result?.definitions.find((definition) => definition.name === 'leads')?.from_types).toEqual(
    ['person']
  )
})
