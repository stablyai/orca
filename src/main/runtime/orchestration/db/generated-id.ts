import { randomBytes } from 'node:crypto'

export { isGeneratedId } from '#shared/orchestration/generated-id'

const GENERATED_ID_BYTES = 6

export function generateId(prefix: string): string {
  return `${prefix}_${randomBytes(GENERATED_ID_BYTES).toString('hex')}`
}
