import { writeTextAtomicallyAsync } from '../../../filesystem/atomic-text-write-async'
import { recordHookConfigWriteFailure } from './hook-config-failure'

export async function writeHooksJsonAsync(
  configPath: string,
  config: Record<string, unknown>,
  options?: { serialized?: string; expectedRaw?: string | null; expectedWritePath?: string }
): Promise<void> {
  try {
    await writeTextAtomicallyAsync(
      configPath,
      options?.serialized ?? `${JSON.stringify(config, null, 2)}\n`,
      options
    )
  } catch (error) {
    recordHookConfigWriteFailure(configPath, error)
  }
}
