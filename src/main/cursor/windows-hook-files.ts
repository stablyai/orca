import { CURSOR_EVENTS } from './hook-events'
import { getWindowsCursorWrapperScript, getWindowsCursorWrapperScriptPath } from './hook-script'
import { getSharedManagedScriptPath } from '../agent-hooks/installation/scripts/managed-hook-script-path'
import {
  refreshManagedScriptIfPresent,
  restoreManagedScript,
  scriptStillExists
} from '../agent-hooks/installation/scripts/managed-hook-script-refresh'
import { publishBundledWindowsNativeHookExecutable } from '../agent-hooks/installation/scripts/windows-native-hook-publish'
import { WINDOWS_NATIVE_HOOK_EXECUTABLE_NAME } from '../agent-hooks/installation/commands/windows-native-hook-executable'

async function publishNativeHook(): Promise<void> {
  await publishBundledWindowsNativeHookExecutable(
    getSharedManagedScriptPath(WINDOWS_NATIVE_HOOK_EXECUTABLE_NAME),
    { createMissing: true }
  )
}

/** Keeps each registered event's wrapper in step with this build. */
export async function refreshWindowsCursorWrapperScripts(coreScriptPath: string): Promise<void> {
  // Only repair an install that exists: Cursor desktop runs without the CLI that gates install().
  if (process.platform !== 'win32' || !(await scriptStillExists(coreScriptPath))) {
    return
  }
  await publishNativeHook()
  for (const event of CURSOR_EVENTS) {
    await refreshManagedScriptIfPresent(
      getWindowsCursorWrapperScriptPath(event),
      getWindowsCursorWrapperScript(event)
    )
  }
}

/** Hook entries must never point at a wrapper the install has not written yet. */
export async function writeWindowsCursorWrapperScripts(): Promise<void> {
  if (process.platform !== 'win32') {
    return
  }
  await publishNativeHook()
  for (const event of CURSOR_EVENTS) {
    await restoreManagedScript(
      getWindowsCursorWrapperScriptPath(event),
      getWindowsCursorWrapperScript(event)
    )
  }
}
