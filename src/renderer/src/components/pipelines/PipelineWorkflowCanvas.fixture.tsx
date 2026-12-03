import { useState } from 'react'
import type { PipelineJsonObject } from '../../../../shared/pipelines/v3/canonical-json'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { NATIVE_WORKFLOW_PROFILE } from '../../../../shared/pipelines/v3/workflow-compiler'
import { WORKFLOW_COMPOSITION_PROFILE } from '../../../../shared/pipelines/v3/workflow-command-profile'
import {
  editCanvasPlan,
  newCanvasDraft,
  newCanvasStage,
  readCanvasDocument
} from './workflow-canvas-document'
import { projectWorkflowGraph } from './workflow-canvas-graph'
import { PipelineWorkflowCanvas } from './PipelineWorkflowCanvas'

const profiles = [NATIVE_WORKFLOW_PROFILE, WORKFLOW_COMPOSITION_PROFILE]
const base = readCanvasDocument(
  newCanvasDraft('fixture-project', 'verify-draft', 'verify', WORKFLOW_COMPOSITION_PROFILE.id, {
    prompt: 'Collect findings.'
  })
)!

const review = {
  ...newCanvasStage('model', 'review'),
  prompt: 'Review the accepted findings.',
  edges: [{ id: 'reviewed', on: 'accepted', to: { end: 'completed' } }]
}
const command: PipelineJsonObject = {
  ...newCanvasStage('operation', 'verify'),
  target: { namespace: 'workspace', selector: 'runWorkspace' },
  outputSchema: {
    type: 'object',
    properties: { findingsCount: { type: 'integer' } },
    additionalProperties: false
  },
  edges: [
    {
      id: 'review-findings',
      on: 'accepted',
      when: { op: 'ge', key: 'findingsCount', value: 1 },
      to: { stageId: 'review' }
    },
    { id: 'no-findings', on: 'accepted', to: { end: 'completed' } },
    { id: 'verify-failed', on: 'failed', to: { end: 'failed' } }
  ]
}

const branching = editCanvasPlan(base, {
  entryStageId: 'verify',
  stages: [command, review],
  maxVisits: 2
})
const parallel = editCanvasPlan(base, {
  entryStageId: 'fan-out',
  stages: [
    {
      ...newCanvasStage('parallel', 'fan-out'),
      concurrency: 2,
      branches: [
        { key: 'lint', stageId: 'verify', inputKey: 'lint', workspace: { kind: 'isolated' } }
      ],
      edges: [{ id: 'join', on: 'accepted', to: { stageId: 'missing' } }]
    },
    { ...command, edges: [] }
  ]
})

function Scenario({ initial }: { initial: string }) {
  const [text, setText] = useState(initial)
  const canvas = readCanvasDocument(text)!
  return (
    <PipelineWorkflowCanvas
      canvas={canvas}
      graph={projectWorkflowGraph(canvas)}
      mode="canvas"
      profiles={profiles}
      onChange={setText}
    />
  )
}

export const desktop = defineFixture({ width: 980, render: () => <Scenario initial={branching} /> })
export const narrow = defineFixture({ width: 390, render: () => <Scenario initial={parallel} /> })
