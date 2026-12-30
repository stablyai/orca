import * as z from 'zod'
import { normalizeCrashStack } from '../../../diagnostics/crash/crash-stack-frames'

const BRIDGE_MAX_PAGE_FAULT_STACK_CHARS = 8_000

export const pageFaultStackSchema = z
  .string()
  .max(BRIDGE_MAX_PAGE_FAULT_STACK_CHARS)
  .optional()
  .catch(undefined)

export type PageFaultStacks = {
  stack?: string
  componentStack?: string
  /** One row failed behind its own boundary; the page still runs. */
  contained?: true
}

function frames(stack: unknown): string | undefined {
  // Frames only, by script name: the page's URL names its host.
  const normalized = normalizeCrashStack(stack).slice(0, BRIDGE_MAX_PAGE_FAULT_STACK_CHARS)
  return normalized === '' ? undefined : normalized
}

/** Where the render failed, for a crash report; a thrown value's getters may throw. */
export function pageFaultStacks(error: unknown, componentStack?: string | null): PageFaultStacks {
  let stack: string | undefined
  try {
    stack = error instanceof Error ? frames(error.stack) : undefined
  } catch {
    stack = undefined
  }
  const components = frames(componentStack)
  return {
    ...(stack === undefined ? {} : { stack }),
    ...(components === undefined ? {} : { componentStack: components })
  }
}
