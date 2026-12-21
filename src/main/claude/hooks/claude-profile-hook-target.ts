import { statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import type { AgentHookInstallStatus } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { readHooksJson } from '../../agent-hooks/installation/configuration/hooks-json-read'
import { writeHooksJson } from '../../agent-hooks/installation/configuration/hooks-json-write'
import { listClaudeProfileHomes } from '../../claude-accounts/profiles/claude-profile-homes'
import * as hs from './hook-settings'

function sameFile(left: string, right: string): boolean {
  if (resolve(left) === resolve(right)) {
    return true
  }
  try {
    // Compare file identity to catch symlinks and case aliases.
    const leftStats = statSync(left, { bigint: true })
    const rightStats = statSync(right, { bigint: true })
    return leftStats.dev === rightStats.dev && leftStats.ino === rightStats.ino
  } catch (error) {
    // Treat uncertain filesystem errors as aliases to avoid editing default-home hooks.
    return !isDefinitiveAbsence(error)
  }
}

export function refuseProfileAtDefaultHome(
  service: { agent: AgentHookInstallStatus['agent']; settings: hs.ClaudeCompatibleHookSettings },
  configDir: string | undefined
): AgentHookInstallStatus | null {
  if (configDir === undefined) {
    return null
  }
  const configPath = hs.getConfigPath(service.settings, configDir)
  const defaultSettings = new Set([
    hs.getConfigPath(service.settings),
    hs.getConfigPath(service.settings, join(homedir(), service.settings.configDirName))
  ])
  if (
    [...defaultSettings].every(
      (path) => !sameFile(configDir, dirname(path)) && !sameFile(configPath, path)
    )
  ) {
    return null
  }
  return {
    agent: service.agent,
    state: 'error',
    configPath,
    managedHooksPresent: false,
    detail: 'Profile settings resolve to the default home'
  }
}

type Status = AgentHookInstallStatus
const err = (
  agent: Status['agent'],
  configPath: string,
  detail: string,
  present = false
): Status => ({
  agent,
  state: 'error',
  configPath,
  managedHooksPresent: present,
  detail
})

export function removeClaudeSettingsHooksAtDir(
  svc: { agent: Status['agent']; displayName: string; settings: hs.ClaudeCompatibleHookSettings },
  configDir: string | undefined,
  getStatus: (dir?: string) => Status
): Status {
  const refused = refuseProfileAtDefaultHome(svc, configDir)
  if (refused) {
    return refused
  }
  const path = hs.getConfigPath(svc.settings, configDir)
  const cfg = readHooksJson(path)
  if (!cfg) {
    return err(svc.agent, path, `Could not parse ${svc.displayName} settings.json`)
  }
  const h = hs.removeManagedHooks(cfg, hs.getManagedScriptFileName(svc.settings))
  const sl = hs.removeManagedStatusLine(h.config, hs.getStatusLineScriptFileName(svc.settings))
  try {
    if (h.changed || sl.changed) {
      writeHooksJson(path, sl.config)
    }
    return getStatus(configDir)
  } catch (e) {
    return err(svc.agent, path, e instanceof Error ? e.message : String(e), true)
  }
}

export function runAcrossClaudeProfiles(
  agent: Status['agent'],
  base: Status,
  onProfile: (dir: string) => Status
): { homes: string[]; status: Status } {
  const userData = getAppEnvironment().getPath('userData')
  let homes: string[] = []
  let extra: Status[]
  try {
    homes = listClaudeProfileHomes(userData, { strictErrors: true })
    extra = homes.map(onProfile)
  } catch (e) {
    extra = [
      err(agent, join(userData, 'claude-profiles'), e instanceof Error ? e.message : String(e))
    ]
  }
  const all = [base, ...extra]
  const worst =
    all.find((s) => s.state === 'error') ??
    all.find((s) => s.managedHooksPresent || s.state !== 'not_installed')
  return { homes, status: worst ?? base }
}
