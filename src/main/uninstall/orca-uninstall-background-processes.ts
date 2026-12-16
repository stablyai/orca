// The `orca serve` service and the terminal daemon: the processes Orca leaves running.
import { access } from 'node:fs/promises'
import { dirname } from 'node:path'
import {
  listInstalledServeServiceUnits,
  removeServeServiceUnit,
  runServeServiceManager
} from '../../shared/remote-runtime/serve-supervisor/serve-service-unit-removal'
import { collapseHomePath } from '../../shared/skills/bundled/bundled-skill-locations'
import type {
  OrcaUninstallPlan,
  OrcaUninstallSimpleEntry
} from '../../shared/uninstall/orca-uninstall-types'
import { UnverifiedTerminalDaemonError } from '../daemon/launch/local-terminal-daemon-stop'
import { daemonRuntimeDirFor } from '../daemon/endpoint/publication/daemon-runtime-dir'
import type { OrcaUninstallHost } from './orca-uninstall-cleanup'
import { resolveEntryPath } from '../filesystem/resolve-entry-path'
import { translateMain } from '../i18n/main-i18n'
import { orcaUninstallErrorText as errorText } from './orca-uninstall-error-text'

async function installedUnits(host: OrcaUninstallHost) {
  const units = await listInstalledServeServiceUnits(host.platform, host.homeDir, {
    run: host.runServiceManager ?? runServeServiceManager
  })
  return Promise.all(
    units.map(async (unit) => ({
      ...unit,
      unitPath: await resolveEntryPath(unit.unitPath)
    }))
  )
}

export async function serviceEntry(
  host: OrcaUninstallHost
): Promise<OrcaUninstallSimpleEntry | null> {
  const units = await installedUnits(host)
  return units.length === 0
    ? null
    : {
        location: units.map((unit) => unit.name).join(', '),
        state: 'present',
        detail: null,
        unitDirectory: dirname(units[0].unitPath)
      }
}

export async function terminalDaemonEntry(
  host: OrcaUninstallHost
): Promise<OrcaUninstallPlan['terminalDaemon']> {
  const location = collapseHomePath(daemonRuntimeDirFor(host.userDataPath), host.homeDir)
  try {
    const targets = await host.listTerminalDaemonTargets()
    return targets.length > 0 ? { targets, location, state: 'present', detail: null } : null
  } catch (error) {
    return {
      targets: [],
      location,
      state: 'needs-user',
      detail:
        error instanceof UnverifiedTerminalDaemonError
          ? translateMain(
              'settings.uninstall.detail.unverifiedDaemon',
              'Orca could not verify the process ID. Stop the terminal background process manually.'
            )
          : errorText(error)
    }
  }
}

export async function runBackgroundService(
  plan: OrcaUninstallPlan,
  host: OrcaUninstallHost
): Promise<OrcaUninstallSimpleEntry | null> {
  const entry = plan.backgroundService
  if (!entry || entry.state === 'removed') {
    return entry
  }
  const run = host.runServiceManager ?? runServeServiceManager
  try {
    // Discover once: a later busctl failure would resolve a fallback directory and hide these units.
    const units = await installedUnits(host)
    if (units.length === 0) {
      return {
        ...entry,
        state: 'error',
        detail: translateMain(
          'settings.uninstall.backgroundService.unitsNotFound',
          'Planned service units could not be found again; not reporting them removed'
        )
      }
    }
    // A planned directory that no longer matches means the manager answer changed; do not touch
    // units in a different directory (e.g. a stale fallback copy) and call that a removal.
    const moved = units.find(
      (unit) => entry.unitDirectory && dirname(unit.unitPath) !== entry.unitDirectory
    )
    if (moved) {
      return {
        ...entry,
        targetChange: 'service-units',
        state: 'error',
        detail: translateMain(
          'settings.uninstall.backgroundService.directoryChanged',
          'Service unit directory changed since planning ({{expectedDirectory}} -> {{actualDirectory}}); nothing was removed',
          { expectedDirectory: entry.unitDirectory, actualDirectory: dirname(moved.unitPath) }
        )
      }
    }
    // Retry may find only the confirmed units that survived a partial removal.
    const approvedNames = new Set(entry.location.split(', '))
    if (units.some((unit) => !approvedNames.has(unit.name))) {
      return {
        ...entry,
        state: 'error',
        targetChange: 'service-units',
        detail: 'Service units changed since confirmation. Review the uninstall plan again.'
      }
    }
    for (const unit of units) {
      await removeServeServiceUnit(unit, run, host.uid)
    }
    const left: string[] = []
    for (const unit of units) {
      if (
        await access(unit.unitPath).then(
          () => true,
          () => false
        )
      ) {
        left.push(unit.name)
      }
    }
    return left.length === 0
      ? { ...entry, state: 'removed', detail: null }
      : {
          ...entry,
          state: 'error',
          detail: translateMain(
            'settings.uninstall.detail.stillInstalledUnits',
            'Still installed: {{units}}',
            { units: left.join(', ') }
          )
        }
  } catch (error) {
    return { ...entry, state: 'error', detail: errorText(error) }
  }
}

export async function runTerminalDaemon(
  plan: OrcaUninstallPlan,
  host: OrcaUninstallHost
): Promise<OrcaUninstallPlan['terminalDaemon']> {
  // Stop only a daemon that was confirmed in the plan; never silently kill an unplanned live daemon.
  const entry = plan.terminalDaemon
  if (!entry || entry.state === 'removed' || entry.state === 'needs-user') {
    return entry
  }
  try {
    const current = await host.listTerminalDaemonTargets()
    if (current.some((target) => !entry.targets.includes(target))) {
      throw new Error('A different terminal daemon started. Review the uninstall plan again.')
    }
    await host.stopTerminalDaemon(entry.targets)
    return { ...entry, state: 'removed', detail: null }
  } catch (error) {
    return { ...entry, state: 'error', detail: errorText(error) }
  }
}
