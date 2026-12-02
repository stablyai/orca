import { lstatSync, realpathSync } from 'node:fs'
import { win32 as pathWin32 } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { withOrcaHookPathOwnership } from '../../../agent-hooks/installation/commands/managed-hook-command-ownership'
import { resolveHostCodexManagedHomeVerdict } from '../../../codex-accounts/managed-homes/host-codex-managed-home-ownership'
import { assertWslDistroRunningForExec } from '../../../wsl/discovery/wsl-background-exec-gate'
import { wslRuntimeHomePathsEqual } from '../../configuration/homes/managed-wsl-codex-home-registry'
import { readEveryMemoizedCodexHookHashes } from '../../trust/hooks/codex-hook-trust-memo'
import type { CodexHookHashes } from '../../trust/hooks/codex-hook-trust-derivation'
import { getInPlaceCodexHookHome } from '../../trust/hooks/codex-hook-orca-approvals'
import {
  removeStaleWslRuntimeManagedHookTrustEntries,
  removeWslRuntimeManagedHookTrustEntries
} from '../../trust/hooks/codex-hook-trust-cleanup'
import { removeRealHomeCodexHookForOptOut } from '../reconciliation/codex-real-home-hook-install'
import { sweepRealHomeCodexHook } from '../reconciliation/codex-real-home-hook-sweep'
import type { CodexWslRuntimeHookInstallPlan } from './codex-wsl-hook-install-plan'

type Ownership = Parameters<typeof resolveHostCodexManagedHomeVerdict>[0]

export type CodexHookRemovalRequest =
  | { mode: 'readHashes' }
  | { mode: 'checkSavedHome'; ownership: Ownership }
  | { mode: 'removeSavedHome'; ownership: Ownership; hashes: CodexHookHashes[] }
  | { mode: 'removeWslHome'; plan: CodexWslRuntimeHookInstallPlan }

export type CodexHookRemovalResult = {
  status?: 'owned' | 'untrusted' | 'indeterminate' | 'removed' | 'unavailable'
  hashes?: CodexHookHashes[]
}

function isRegularCodexHookFileOrAbsent(path: string): boolean {
  try {
    return lstatSync(path).isFile()
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return true
    }
    throw error
  }
}

function removeWslHome(plan: CodexWslRuntimeHookInstallPlan): void {
  const homePath = pathWin32.dirname(plan.tomlPath)
  let resolved: string
  try {
    resolved = realpathSync(homePath)
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return
    }
    throw error
  }
  if (
    !wslRuntimeHomePathsEqual(resolved, homePath) ||
    !isRegularCodexHookFileOrAbsent(plan.configPath) ||
    !isRegularCodexHookFileOrAbsent(plan.tomlPath)
  ) {
    throw new Error('The Codex home or its hook configuration is redirected.')
  }
  const result = withOrcaHookPathOwnership(() =>
    sweepRealHomeCodexHook({
      homePath,
      hooksJsonPath: plan.configPath,
      tomlPath: plan.tomlPath,
      keySourcePaths: [plan.trustConfigPath]
    })
  )
  if (result === 'unavailable') {
    throw new Error('Could not read Codex hooks.json.')
  }
  removeStaleWslRuntimeManagedHookTrustEntries(plan.tomlPath, [])
  removeWslRuntimeManagedHookTrustEntries(plan)
}

export async function runCodexHookRemoval(
  request: CodexHookRemovalRequest
): Promise<CodexHookRemovalResult> {
  switch (request.mode) {
    case 'readHashes':
      return { hashes: readEveryMemoizedCodexHookHashes() }
    case 'checkSavedHome':
      return { status: resolveHostCodexManagedHomeVerdict(request.ownership).kind }
    case 'removeSavedHome': {
      if (resolveHostCodexManagedHomeVerdict(request.ownership).kind !== 'owned') {
        return { status: 'unavailable' }
      }
      const home = getInPlaceCodexHookHome(request.ownership.candidatePath)
      if (
        !isRegularCodexHookFileOrAbsent(home.hooksJsonPath) ||
        !isRegularCodexHookFileOrAbsent(home.tomlPath)
      ) {
        return { status: 'unavailable' }
      }
      const status = await withOrcaHookPathOwnership(() =>
        removeRealHomeCodexHookForOptOut(request.hashes, home)
      )
      return { status }
    }
    case 'removeWslHome':
      await assertWslDistroRunningForExec(request.plan.wslDistro)
      removeWslHome(request.plan)
      return { status: 'removed' }
  }
}
