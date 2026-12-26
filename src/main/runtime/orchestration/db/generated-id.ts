import { randomBytes } from 'node:crypto'
import { GENERATED_ID_BYTES } from '#shared/orchestration/generated-id'

export { isGeneratedId } from '#shared/orchestration/generated-id'

export function generateId(prefix: string): string {
  return `${prefix}_${randomBytes(GENERATED_ID_BYTES).toString('hex')}`
}
