import fs from 'node:fs'
import { z } from 'zod'
import { writeOwnerOnlyFile } from './env-file'

const stateSchema = z.object({
  machineId: z.string().optional(),
  /** Engine version that last started; cleared by install. */
  version: z.string().optional()
})

export type ServiceState = z.infer<typeof stateSchema>

export function readServiceState(file: string): ServiceState {
  try {
    return stateSchema.parse(JSON.parse(fs.readFileSync(file, 'utf8')))
  } catch {
    // Unreadable state reads as a fresh install, which turns run agents off.
    return {}
  }
}

export function writeServiceState(file: string, state: ServiceState): void {
  writeOwnerOnlyFile(file, `${JSON.stringify(state)}\n`)
}
