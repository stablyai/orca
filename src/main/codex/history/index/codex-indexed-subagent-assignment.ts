import { readCodexRolloutPath } from '../../../foreign-sqlite-readers/foreign-sqlite-reader-spawn'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import { readCodexSubagentAssignmentFiles } from '../rollouts/codex-subagent-assignment-read'
import { toWindowsWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { admitWslTranscriptPath } from '../../../native-chat/transcript-filesystem/wsl-transcript-running-admission'

export async function readIndexedCodexSubagentAssignment(input: {
  childThreadId: string
  parentThreadId: string
  codexHome: string
  wslDistro: string | null
  signal: AbortSignal
}) {
  input.signal.throwIfAborted()
  const home =
    process.platform === 'win32' && input.wslDistro && input.codexHome.startsWith('/')
      ? toWindowsWslUncPath(input.codexHome, input.wslDistro)
      : input.codexHome
  await admitWslTranscriptPath(home)
  input.signal.throwIfAborted()
  const childPath = await waitForPromiseWithSignal(
    readCodexRolloutPath(home, input.childThreadId),
    input.signal
  )
  input.signal.throwIfAborted()
  return childPath
    ? readCodexSubagentAssignmentFiles({
        ...input,
        childPath,
        parentPath: () =>
          waitForPromiseWithSignal(readCodexRolloutPath(home, input.parentThreadId), input.signal)
      })
    : null
}
