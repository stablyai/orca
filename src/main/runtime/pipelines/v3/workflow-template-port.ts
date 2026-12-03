import type { WorkflowTemplates } from './workflow-templates'

export const WORKFLOW_TEMPLATE_OPS = [
  'loadDraft',
  'listDrafts',
  'listReleases',
  'saveDraft',
  'preview',
  'publish',
  'resolve',
  'engineRun',
  'reserveEngineRun'
] as const satisfies readonly (keyof WorkflowTemplates)[]

export type WorkflowTemplateStore = Pick<WorkflowTemplates, (typeof WORKFLOW_TEMPLATE_OPS)[number]>
export type WorkflowTemplatePort = {
  [K in keyof WorkflowTemplateStore]: (
    ...args: Parameters<WorkflowTemplateStore[K]>
  ) => ReturnType<WorkflowTemplateStore[K]> | Promise<ReturnType<WorkflowTemplateStore[K]>>
}
