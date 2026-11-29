import { CURSOR_EVENTS } from './hook-events'
import { getWindowsCursorWrapperScript, getWindowsCursorWrapperScriptPath } from './hook-script'
import {
  restoreManagedScript,
  scriptStillExists
} from '../agent-hooks/installation/scripts/managed-hook-script-refresh'

/** Keeps each registered event's wrapper in step with this build. */
export async function refreshWindowsCursorWrapperScripts(coreScriptPath: string): Promise<void> {
  // Only repair an install that exists: Cursor desktop runs without the CLI that gates install().
  if (process.platform !== 'win32' || !(await scriptStillExists(coreScriptPath))) {
    return
  }
  await writeWindowsCursorWrapperScripts()
}

/** Hook entries must never point at a wrapper the install has not written yet. */
export async function writeWindowsCursorWrapperScripts(): Promise<void> {
  if (process.platform !== 'win32') {
    return
  }
  for (const event of CURSOR_EVENTS) {
    await restoreManagedScript(
      getWindowsCursorWrapperScriptPath(event),
      getWindowsCursorWrapperScript(event)
    )
  }
}
