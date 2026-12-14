import { describe, expect, it, vi } from 'vitest'
import {
  createHarnessExampleFlow,
  HARNESS_EXAMPLE_FLOW_ID,
  HARNESS_EXAMPLE_FLOW_VERSION
} from '../../shared/harness/harness-example-flow'
import { EMPTY_HARNESS_PROJECT } from '../../shared/harness/harness-flow-normalize'
import type { HarnessFlow } from '../../shared/harness/harness-flow-types'
import { withCurrentBuiltins, type HarnessSeedFile } from './harness-builtin-flow-seeding'

const { SECOND_FLOW_ID, SECOND_FLOW_VERSION, createSecondBuiltinFlow } = vi.hoisted(() => {
  const SECOND_FLOW_ID = 'second-builtin'
  const SECOND_FLOW_VERSION = 2

  function createSecondBuiltinFlow(now: number): HarnessFlow {
    return {
      schemaVersion: 1,
      id: SECOND_FLOW_ID,
      name: 'Segundo flujo',
      description: '',
      scope: { kind: 'global' },
      basedOnFlowId: null,
      defaultAgent: 'claude',
      sharedInstructions: '',
      project: EMPTY_HARNESS_PROJECT,
      nodes: [],
      edges: [],
      updatedAt: now
    }
  }

  return { SECOND_FLOW_ID, SECOND_FLOW_VERSION, createSecondBuiltinFlow }
})

// Exercises withCurrentBuiltins' multi-builtin seeding/ordering logic against a second synthetic
// built-in flow, independent of whichever real flows HARNESS_BUILTIN_FLOWS currently ships.
vi.mock('../../shared/harness/harness-builtin-flows', () => ({
  HARNESS_BUILTIN_FLOWS: [
    {
      id: HARNESS_EXAMPLE_FLOW_ID,
      version: HARNESS_EXAMPLE_FLOW_VERSION,
      create: createHarnessExampleFlow
    },
    {
      id: SECOND_FLOW_ID,
      version: SECOND_FLOW_VERSION,
      create: createSecondBuiltinFlow
    }
  ]
}))

const EMPTY: HarnessSeedFile = {
  seeded: false,
  exampleVersion: 0,
  exampleSeededAt: null,
  builtins: {},
  flows: []
}

describe('withCurrentBuiltins', () => {
  it('seeds every built-in flow into a new file, in catalog order', () => {
    const next = withCurrentBuiltins(EMPTY, 5)!
    expect(next.flows.map((flow) => flow.id)).toEqual([HARNESS_EXAMPLE_FLOW_ID, SECOND_FLOW_ID])
    expect(next).toMatchObject({
      seeded: true,
      exampleVersion: HARNESS_EXAMPLE_FLOW_VERSION,
      exampleSeededAt: 5,
      builtins: { [SECOND_FLOW_ID]: { version: SECOND_FLOW_VERSION, seededAt: 5 } }
    })
    expect(withCurrentBuiltins(next, 9)).toBeNull()
  })

  it('adds a new built-in to a file from before it existed without touching an edited example', () => {
    const edited = { ...createHarnessExampleFlow(1), name: 'Mío', updatedAt: 2 }
    const file: HarnessSeedFile = {
      ...EMPTY,
      seeded: true,
      exampleVersion: HARNESS_EXAMPLE_FLOW_VERSION,
      exampleSeededAt: 1,
      flows: [edited]
    }
    const next = withCurrentBuiltins(file, 7)!
    expect(next.flows.map((flow) => [flow.id, flow.name])).toEqual([
      [SECOND_FLOW_ID, 'Segundo flujo'],
      [HARNESS_EXAMPLE_FLOW_ID, 'Mío']
    ])
    expect(next.exampleSeededAt).toBe(1)
  })

  it('does not bring back a built-in the person deleted', () => {
    const file: HarnessSeedFile = {
      ...EMPTY,
      seeded: true,
      exampleVersion: 1,
      exampleSeededAt: 1,
      builtins: { [SECOND_FLOW_ID]: { version: 0, seededAt: 1 } }
    }
    const next = withCurrentBuiltins(file, 7)!
    expect(next.flows).toEqual([])
    expect(next.builtins[SECOND_FLOW_ID]!.version).toBe(SECOND_FLOW_VERSION)
  })
})
