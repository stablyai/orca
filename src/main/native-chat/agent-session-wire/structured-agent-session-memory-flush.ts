import type { ZodRawShape } from 'zod'

export type StructuredMemoryFlushPlan = {
  prompt: string
  tools: {
    name: string
    description: string
    schema: ZodRawShape
    invoke: (input: unknown) => Promise<unknown>
  }[]
  revalidate: () => Promise<void>
}

export type PrepareAutomaticMemoryFlush = (input: {
  sessionId: string
  fence: number
  signal: AbortSignal
}) => Promise<StructuredMemoryFlushPlan | null>

export type StructuredMemoryFlushAdapter = {
  memoryFlush?(input: { sessionId: string; fence: number; signal?: AbortSignal }): Promise<void>
}
