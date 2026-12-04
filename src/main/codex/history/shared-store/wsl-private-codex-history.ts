import { posix } from 'node:path'
import { getAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import type { CodexAccountSelectionTarget } from '../../../../shared/agent-accounts/codex/codex-selection-lane'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import {
  getSelectedCodexAccountIdForTarget,
  getWslManagedHomeIdentity,
  normalizeCodexRuntimeSelection
} from '../../../codex-accounts/account-management/runtime-selection'
import { isCodexHistorySharedAcrossAccounts } from '../../../codex-accounts/runtime-home/routing/codex-history-sharing'
import { TerminalSpawnDeferredError } from '../../../daemon/admission/terminal-spawn-deferred-error'

const verifiedByUserData = new Map<string, Set<string>>()

export type WslPrivateHistoryEvidence = ReturnType<typeof createWslPrivateHistoryEvidence>

export async function awaitPrivateHistoryProof(
  pass: Promise<void>,
  evidence: WslPrivateHistoryEvidence,
  target: { distro: string; launchedHome: string }
): Promise<void> {
  await pass.catch((cause: unknown) => {
    throw new TerminalSpawnDeferredError('user_resume_required', { cause })
  })
  if (!(await evidence.has(target.distro, target.launchedHome))) {
    throw new TerminalSpawnDeferredError('user_resume_required')
  }
}

/** Process-scoped proof; never survives restarts or downgrades that may re-share the home. */
export function createWslPrivateHistoryEvidence(
  userData = () => getAppEnvironment().getPath('userData')
) {
  const key = (distro: string, home: string): string =>
    `${distro.trim().toLowerCase()}\0${posix.normalize(home).replace(/\/$/, '')}`
  return {
    async has(distro: string, home: string): Promise<boolean> {
      return verifiedByUserData.get(userData())?.has(key(distro, home)) ?? false
    },
    async invalidate(distro: string, home: string): Promise<void> {
      const scope = userData()
      const entries = verifiedByUserData.get(scope)
      entries?.delete(key(distro, home))
      if (entries?.size === 0) {
        verifiedByUserData.delete(scope)
      }
    },
    async record(distro: string, home: string): Promise<void> {
      const scope = userData()
      let entries = verifiedByUserData.get(scope)
      if (!entries) {
        entries = new Set<string>()
        verifiedByUserData.set(scope, entries)
      }
      entries.add(key(distro, home))
    }
  }
}

export type WslPrivateHistorySettings = Partial<
  Pick<
    GlobalSettings,
    | 'activeCodexManagedAccountId'
    | 'activeCodexManagedAccountIdsByRuntime'
    | 'codexManagedAccounts'
    | 'codexShareHistoryAcrossAccounts'
  >
>

export function assertPrivateWslCodexHistoryForRestore(
  settings: WslPrivateHistorySettings | undefined,
  target: CodexAccountSelectionTarget,
  evidence = createWslPrivateHistoryEvidence()
): Promise<void> | undefined {
  if (!settings || target.runtime !== 'wsl' || isCodexHistorySharedAcrossAccounts(settings)) {
    return
  }
  const distro = target.wslDistro?.trim().toLowerCase()
  const selected = distro
    ? [getSelectedCodexAccountIdForTarget(settings, target)]
    : Object.values(normalizeCodexRuntimeSelection(settings).wsl)
  const homes = (settings.codexManagedAccounts ?? []).flatMap((account) => {
    const home = selected.includes(account.id) ? getWslManagedHomeIdentity(account) : null
    return home && (!distro || home.distro.toLowerCase() === distro) ? [home] : []
  })
  if (homes.length === 0) {
    return
  }
  return Promise.all(homes.map((home) => evidence.has(home.distro, home.linuxHomePath))).then(
    (verified) => {
      if (verified.includes(false)) {
        throw new TerminalSpawnDeferredError('user_resume_required')
      }
    }
  )
}
