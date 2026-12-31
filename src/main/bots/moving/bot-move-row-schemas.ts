import type { OrcaRuntimeService } from '../../runtime/orca-runtime'

/** The row stores a package carries, at the schema version each is written in. */
export async function botMoveRowSchemas(
  runtime: OrcaRuntimeService
): Promise<Record<string, number>> {
  return { items: await runtime.parts.bots.botItems.store().moveRowSchema(), work: 1 }
}
