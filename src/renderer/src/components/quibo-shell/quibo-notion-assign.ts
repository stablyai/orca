import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { notionAssignConnection } from '@/runtime/notion/runtime-notion-client'

/** Null when the organisation now has the connection, else why not. */
export async function assignNotionConnection(
  target: RuntimeClientTarget,
  organisationId: string
): Promise<string | null> {
  try {
    const result = await notionAssignConnection(target, organisationId)
    return result.ok ? null : result.error
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}
