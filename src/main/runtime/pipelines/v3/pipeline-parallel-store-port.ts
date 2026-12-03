import type { PipelineParallelJournal } from './pipeline-parallel-journal'

export const PIPELINE_PARALLEL_STORE_OPS = [
  'read',
  'receipt',
  'sync',
  'reserve',
  'bindWorkspace',
  'bindCommand',
  'mutateAttempt',
  'settle',
  'preserve',
  'facts'
] as const satisfies readonly (keyof PipelineParallelJournal)[]

export type ParallelJournalPort = {
  [K in (typeof PIPELINE_PARALLEL_STORE_OPS)[number]]: (
    ...args: Parameters<PipelineParallelJournal[K]>
  ) => ReturnType<PipelineParallelJournal[K]> | Promise<ReturnType<PipelineParallelJournal[K]>>
}
