import { createHash } from 'node:crypto'
import { lstat, mkdir, rm, writeFile } from 'node:fs/promises'
import { join, posix } from 'node:path'
import { getAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import { errnoCodeOrUnknown } from '../../../../shared/errors/errno-code'
import type { CodexAccountSelectionTarget } from '../../../../shared/agent-accounts/codex/codex-selection-lane'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import {
  getSelectedCodexAccountIdForTarget,
  getWslManagedHomeIdentity,
  normalizeCodexRuntimeSelection
} from '../../../codex-accounts/account-management/runtime-selection'
import { isCodexHistorySharedAcrossAccounts } from '../../../codex-accounts/runtime-home/routing/codex-history-sharing'
import { TerminalSpawnDeferredError } from '../../../daemon/admission/terminal-spawn-deferred-error'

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

export function createWslPrivateHistoryEvidence(
  userData = () => getAppEnvironment().getPath('userData')
) {
  const dir = (): string => join(userData(), 'wsl-private-codex-history')
  const marker = (distro: string, home: string): string => {
    const key = createHash('sha256')
      .update(distro.trim().toLowerCase())
      .update('\0')
      .update(posix.normalize(home).replace(/\/$/, ''))
      .digest('hex')
    return join(dir(), key)
  }
  return {
    async has(distro: string, home: string): Promise<boolean> {
      return lstat(marker(distro, home)).then(
        (file) => file.isFile() && file.size === 0,
        () => false
      )
    },
    async invalidate(distro: string, home: string): Promise<void> {
      await rm(marker(distro, home), { force: true })
    },
    async record(distro: string, home: string): Promise<void> {
      await mkdir(dir(), { recursive: true })
      try {
        await writeFile(marker(distro, home), '', { flag: 'wx', mode: 0o600 })
      } catch (error) {
        if (errnoCodeOrUnknown(error) !== 'EEXIST') {
          throw error
        }
      }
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
