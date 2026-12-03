import type { PipelineFixtureReports } from './pipeline-fixture-reports'
import type { PipelineResourceJournal } from './pipeline-resource-journal'

export const PIPELINE_RESOURCE_JOURNAL_OPS = ['acquire', 'verify', 'release', 'facts'] as const
export const PIPELINE_FIXTURE_REPORT_OPS = [
  'observe',
  'acquire',
  'verify',
  'release',
  'write',
  'receipt',
  'cleanup',
  'cleanupReceipt'
] as const

type ResourceMethods<T, K extends keyof T> = {
  [P in K]: T[P] extends (...args: infer A) => infer R ? (...args: A) => R | Promise<R> : never
}

export type PipelineResourceStorePort = {
  journal: ResourceMethods<PipelineResourceJournal, (typeof PIPELINE_RESOURCE_JOURNAL_OPS)[number]>
  reports: ResourceMethods<PipelineFixtureReports, (typeof PIPELINE_FIXTURE_REPORT_OPS)[number]>
}
