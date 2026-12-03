import * as z from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { WorkflowDraftAuthoring } from '../../../../shared/pipelines/v3/workflow-authoring-contract'
import {
  WorkflowManifestPin,
  WorkflowPlan,
  workflowId
} from '../../../../shared/pipelines/v3/workflow-contract'

export const GeneratedWorkflow = lazyZodSchema(() =>
  z.strictObject({
    authoring: WorkflowDraftAuthoring,
    workflow: z
      .strictObject({
        compilerProfile: z.string().min(1).max(128).nullish(),
        plan: WorkflowPlan,
        operations: z.record(workflowId, WorkflowManifestPin),
        commands: z.record(workflowId, workflowId).optional()
      })
      .nullable(),
    missing: z
      .array(
        z.strictObject({
          capability: z.string().min(1).max(120),
          description: z.string().min(1).max(500)
        })
      )
      .max(8)
  })
)
