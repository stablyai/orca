import { getWindowsAdministratorStatus } from '../../windows/windows-administrator-status'

/** Sync with config/nsis/orca-relaunch.nsh. */
const KEEP_ADMINISTRATOR_ARG = '--orca-keep-administrator'

type SpawnInstaller = (command: string, args?: string[], ...rest: unknown[]) => Promise<boolean>

const configured = new WeakSet<object>()

// electron-updater starts NSIS synchronously and has no option for extra arguments.
export async function prepareWindowsUpdateRelaunch(
  updater: object,
  readStatus: () => Promise<boolean | null> = getWindowsAdministratorStatus
): Promise<void> {
  // The first answer can come from a check another caller started, so an unanswered one is asked again.
  const isAdministrator = (await readStatus()) ?? (await readStatus())
  if (isAdministrator !== true || configured.has(updater)) {
    return
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Windows uses NsisUpdater, whose spawnLog is protected.
  const nsis = updater as { spawnLog?: SpawnInstaller }
  // Losing administrator rights is better than losing the update.
  if (typeof nsis.spawnLog !== 'function') {
    return
  }
  const spawnInstaller = nsis.spawnLog.bind(updater)
  configured.add(updater)
  nsis.spawnLog = (command, args = [], ...rest) => {
    const updated = args.indexOf('--updated')
    // Not at the end: NSIS reads everything after /D= as the install folder.
    return spawnInstaller(
      command,
      updated === -1 ? args : args.toSpliced(updated + 1, 0, KEEP_ADMINISTRATOR_ARG),
      ...rest
    )
  }
}
