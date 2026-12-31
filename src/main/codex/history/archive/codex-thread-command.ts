import { runProcess } from '@orca/process-host'
import { buildNativeDeleteEnv } from '../../../ai-vault/deletion/session-delete-command'
import { resolveCodexCommandForDelete } from '../../../codex-cli/command'

const COMMAND_TIMEOUT_MS = 30_000
const MAX_OUTPUT_BYTES = 16 * 1024

/** `codex archive` or `codex unarchive` in one home; false when Codex refuses or cannot run. */
export async function runCodexThreadCommand(
  command: 'archive' | 'unarchive',
  threadId: string,
  codexHome: string
): Promise<boolean> {
  try {
    const result = await runProcess(
      {
        program: await resolveCodexCommandForDelete(),
        args: ['--no-daemon', command, threadId],
        env: buildNativeDeleteEnv(process.env, { CODEX_HOME: codexHome }, []),
        timeoutMs: COMMAND_TIMEOUT_MS,
        maxOutputBytes: MAX_OUTPUT_BYTES
      },
      'tail'
    )
    return result.code === 0 && !result.timedOut
  } catch {
    return false
  }
}
