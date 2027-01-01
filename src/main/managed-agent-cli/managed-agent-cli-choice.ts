// One neutral rule choosing between the user's own agent CLI and Orca's managed copy.

import { hasReachedAppVersion } from '#shared/app-lifecycle/identity/app-version'
import { isPathInsideOrEqual } from '#shared/file-access/cross-platform-path'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import { captureLoginShellEnvironment } from '../shell-environment/login-shell-environment'
import {
  installedManagedAgentCommand,
  managedAgentCli,
  managedAgentCommand,
  requestManagedAgentCopy,
  type ManagedAgentCliId
} from './managed-agent-cli-registry'

export type ManagedAgentCliChoiceInput = {
  agent: ManagedAgentCliId
  ownCommand: string | null
  minimumVersion: string
  /** Own installs below this version stay untouched instead of switching to Orca's copy. */
  stayOwnBelowVersion?: string
  readVersion: (program: string) => Promise<string | null>
  dataDirectory?: string | null
  loginShellCaptured?: boolean
  countUse?: boolean
  wantManagedCopy?: boolean
}

export type ManagedAgentCliChoice = {
  command: string | null
  source: 'own' | 'managed' | null
  ownCommand: string | null
  ownVersion: string | null
  olderOwnPresent: boolean
  mayMarkPrivateLoginReady: boolean
  wantsManagedCopy: boolean
}

const choice = (overrides: Partial<ManagedAgentCliChoice> = {}): ManagedAgentCliChoice => ({
  command: null,
  source: null,
  ownCommand: null,
  ownVersion: null,
  olderOwnPresent: false,
  mayMarkPrivateLoginReady: false,
  wantsManagedCopy: false,
  ...overrides
})

function ownOutsideManagedRoot(
  agent: ManagedAgentCliId,
  ownCommand: string | null,
  managed: string | null,
  dataDirectory?: string | null
): string | null {
  if (!ownCommand || (managed && ownCommand === managed)) {
    return null
  }
  try {
    const root = managedAgentCli(agent).runtime.root(dataDirectory ?? getProfileUserDataPath())
    return isPathInsideOrEqual(root, ownCommand) ? null : ownCommand
  } catch {
    return ownCommand
  }
}

/** Chooses between the user's own CLI and Orca's managed copy. Paths inside Orca's own folder
 *  never count as the user's own; unreadable own versions keep the user's own. */
export async function chooseManagedAgentCli(
  input: ManagedAgentCliChoiceInput
): Promise<ManagedAgentCliChoice> {
  const { agent, minimumVersion, stayOwnBelowVersion } = input
  const managed = installedManagedAgentCommand(agent)
  const own = ownOutsideManagedRoot(agent, input.ownCommand, managed, input.dataDirectory)
  if (!own) {
    if (!managed) {
      return choice()
    }
    if (input.countUse) {
      managedAgentCommand(agent)
    }
    // "No own CLI" counts for readiness marks only when the login shell's PATH was actually read.
    const shellCaptured =
      input.loginShellCaptured ??
      (await captureLoginShellEnvironment({ cachedOnly: true })).status !== 'fallback'
    return choice({ command: managed, source: 'managed', mayMarkPrivateLoginReady: shellCaptured })
  }
  // Without an installed copy and outside a chat start that can request one, own always wins.
  if (!managed && !input.wantManagedCopy) {
    return choice({ command: own, source: 'own', ownCommand: own, mayMarkPrivateLoginReady: true })
  }
  const ownVersion = await input.readVersion(own)
  if (ownVersion === null || hasReachedAppVersion(ownVersion, minimumVersion)) {
    return choice({
      command: own,
      source: 'own',
      ownCommand: own,
      ownVersion,
      mayMarkPrivateLoginReady: ownVersion !== null
    })
  }
  if (stayOwnBelowVersion && !hasReachedAppVersion(ownVersion, stayOwnBelowVersion)) {
    return choice({
      command: own,
      source: 'own',
      ownCommand: own,
      ownVersion,
      olderOwnPresent: true
    })
  }
  if (managed) {
    if (input.countUse) {
      managedAgentCommand(agent)
    }
    return choice({
      command: managed,
      source: 'managed',
      ownCommand: own,
      ownVersion,
      olderOwnPresent: true
    })
  }
  if (input.wantManagedCopy) {
    requestManagedAgentCopy(agent)
  }
  return choice({
    command: own,
    source: 'own',
    ownCommand: own,
    ownVersion,
    olderOwnPresent: true,
    wantsManagedCopy: true
  })
}
