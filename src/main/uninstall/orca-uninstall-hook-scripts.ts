import { readdir, rm, rmdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import { collapseHomePath } from '../../shared/skills/bundled/bundled-skill-locations'
import type { OrcaUninstallPlan } from '../../shared/uninstall/orca-uninstall-types'
import { PLUGIN_AGENTS } from '../agent-hooks/installation/opencode-pi-plugin-hook-files'
import {
  existingHookTarget,
  resolveHookEntryPath
} from '../agent-hooks/installation/hook-removal-paths'
import { getManagedAgentHookStatuses } from '../agent-hooks/installation/managed-agent-hook-controls'
import type { OrcaUninstallHost } from './orca-uninstall-cleanup'
import { otherBuildUsesScriptsDetail, stillUsedByAgentsDetail } from './orca-uninstall-detail-copy'
import { orcaUninstallErrorText as errorText } from './orca-uninstall-error-text'

export async function hookScriptsEntry(homeDir: string): Promise<OrcaUninstallPlan['hookScripts']> {
  const path = join(homeDir, '.orca', 'agent-hooks')
  try {
    const targetPath = await existingHookTarget(path, 'entry')
    if (!targetPath) {
      return null
    }
    return {
      location: collapseHomePath(targetPath, homeDir),
      targetPath,
      state: 'present',
      detail: null
    }
  } catch (error) {
    return { location: collapseHomePath(path, homeDir), state: 'error', detail: errorText(error) }
  }
}

export async function runHookScripts(
  plan: OrcaUninstallPlan,
  host: OrcaUninstallHost
): Promise<OrcaUninstallPlan['hookScripts']> {
  const entry = plan.hookScripts
  if (!entry || entry.state === 'removed') {
    return entry
  }
  if (plan.otherOrcaBuildName) {
    return {
      ...entry,
      state: 'kept-shared',
      detail: otherBuildUsesScriptsDetail(plan.otherOrcaBuildName)
    }
  }
  try {
    // A retry may run long after the plan was captured. Unreadable hooks may still invoke these files.
    const live = await getManagedAgentHookStatuses(host.launchSettings ?? {})
    const references = new Set([
      ...plan.agents
        .filter((agent) => agent.state !== 'removed' && !PLUGIN_AGENTS.has(agent.agent))
        .map(({ agent }) => agent),
      ...live
        .filter((status) => status.managedHooksPresent || status.state !== 'not_installed')
        .map(({ agent }) => agent)
    ])
    if (references.size) {
      return {
        ...entry,
        state: 'kept-shared',
        detail: stillUsedByAgentsDetail([...references].join(', '))
      }
    }
    const orcaDir = join(host.homeDir, '.orca')
    const target = await resolveHookEntryPath(join(orcaDir, 'agent-hooks')).catch((error) => {
      if (isDefinitiveAbsence(error)) {
        return null
      }
      throw error
    })
    if (target && target !== entry.targetPath) {
      return {
        ...entry,
        state: 'error',
        targetChange: 'hook-scripts',
        detail:
          'Hook scripts directory changed since confirmation. Review the uninstall plan again.'
      }
    }
    if (target) {
      await rm(target, { recursive: true, force: true })
      const parent = dirname(target)
      // A linked .orca does not grant permission to remove its destination.
      if (
        (await resolveHookEntryPath(orcaDir)) === parent &&
        (await readdir(parent).catch(() => ['?'])).length === 0
      ) {
        await rmdir(parent)
      }
    }
    return { ...entry, state: 'removed', detail: null }
  } catch (error) {
    return { ...entry, state: 'error', detail: errorText(error) }
  }
}
