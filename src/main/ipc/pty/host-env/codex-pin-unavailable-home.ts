import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { getAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import type { CodexAccountSelectionTarget } from '../../../../shared/agent-accounts/codex/codex-selection-lane'
import type { GetSelectedCodexHomePath } from '../../../pty/host-env/types'
import { isAgentSessionPreSpawnError } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'

const UNAVAILABLE_PIN_NOTE =
  "This workspace's Codex account pin names an account that is no longer available here.\n"

/**
 * A terminal that does not launch Codex still opens when its workspace's Codex pin cannot run, but
 * its CODEX_HOME names a file, so a typed `codex` refuses instead of running another login. Codex
 * launches still refuse with the pin error.
 */
export async function selectTerminalCodexHome(
  select: GetSelectedCodexHomePath | undefined,
  target: CodexAccountSelectionTarget,
  launchEnv: NodeJS.ProcessEnv | undefined,
  launchesCodex: boolean,
  userDataPath = (): string => getAppEnvironment().getPath('userData')
): Promise<string | null> {
  try {
    return (await select?.(target, launchEnv, { launchesCodex })) ?? null
  } catch (error) {
    if (
      launchesCodex ||
      !isAgentSessionPreSpawnError(error) ||
      error.reason !== 'pinnedAccountUnavailable'
    ) {
      throw error
    }
    // An unwritable note must not stop the shell: a path under the app's executable file is one
    // no folder can ever be made at, so Codex still refuses there.
    return Promise.resolve()
      .then(() => writeUnavailablePinHome(userDataPath()))
      .catch(() => join(process.execPath, 'codex-pinned-unavailable'))
  }
}

async function writeUnavailablePinHome(userDataPath: string): Promise<string> {
  const placeholder = join(userDataPath, 'codex-pinned-unavailable')
  await mkdir(userDataPath, { recursive: true })
  // Throws if a directory, which Codex could run in, holds the name.
  await writeFile(placeholder, UNAVAILABLE_PIN_NOTE)
  return placeholder
}
