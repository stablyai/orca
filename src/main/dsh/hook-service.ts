import { constants, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { type FileHandle, lstat, open, readFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { SFTPWrapper } from 'ssh2'

import type {
  AgentHookInstallState,
  AgentHookInstallStatus
} from '../../shared/agent-hook-listener/configuration/agent-hook-types'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import { buildWindowsAgentHookPostCommand } from '../agent-hooks/installation/commands/windows-agent-hook-post-command'
import type { CommandOverrideSettings } from '../agent-hooks/installation/local-agent-cli-presence'
import { writeHooksJson } from '../agent-hooks/installation/configuration/hooks-json-write'
import { writeHooksJsonAsync } from '../agent-hooks/installation/configuration/hooks-json-write-async'
import { ConcurrentFileEditError } from '../filesystem/concurrent-file-edit-guard'
import { writeManagedScript } from '../agent-hooks/installation/scripts/managed-hook-script-write'
import { refreshManagedScriptIfPresent } from '../agent-hooks/installation/scripts/managed-hook-script-refresh'
import {
  readTextFileRemote,
  writeTextFileRemoteAtomic
} from '../agent-hooks/installation/remote/hook-text-files-remote'
import { writeManagedScriptRemote } from '../agent-hooks/installation/scripts/managed-script-write-remote'
import {
  buildPosixHookPayloadCapture,
  buildPosixHookSpoolLines,
  buildWindowsCmdPaneEarlyExitLine
} from '../agent-hooks/installation/scripts/hook-stdin-contract'
import { buildPosixAgentHookPostCommand } from '../agent-hooks/installation/scripts/hook-post-command'
import {
  buildPosixScrubSafeEnvRestoreLines,
  buildWindowsScrubSafeEnvRestoreLines
} from '../../shared/agent-hook-listener/transport/agent-hook-scrub-safe-env'
import { errorMessage } from '../../shared/errors/error-message'
import {
  applyManagedDshPatch,
  isDshPatchFileUnappendable,
  readManagedDshHooksConfigPath,
  removeManagedDshPatch
} from './dsh-home-patch'
import {
  checkDshHookPackages,
  checkRemoteDshHookPackages,
  type DshHookPackagesCheck
} from './dsh-hook-packages'
import { getDshHome } from './dsh-home'
import {
  buildDshManagedHooksFile,
  DSH_HOOK_EVENTS,
  getDshConfigPath,
  getDshManagedCommand,
  getDshManagedCommandMatcher,
  getDshManagedHooksPath,
  getDshManagedScriptPath,
  getDshRemoteConfigPath,
  getDshRemoteManagedCommand,
  getDshRemoteManagedHooksPath,
  readManagedDshHookEvents
} from './hook-settings'

function getManagedScript(target: 'local' | 'posix' = 'local'): string {
  if (target === 'local' && process.platform === 'win32') {
    return [
      '@echo off',
      'setlocal DisableDelayedExpansion',
      // Restore DSH-scrubbed KEY/TOKEN variables before any guard or spool code reads them.
      ...buildWindowsScrubSafeEnvRestoreLines(),
      buildWindowsCmdPaneEarlyExitLine(),
      buildWindowsAgentHookPostCommand('dsh'),
      'exit /b 0',
      ''
    ].join('\r\n')
  }

  return [
    '#!/bin/sh',
    // DSH scrubs KEY/TOKEN variables; recover canonical names from the aliases set at spawn.
    ...buildPosixScrubSafeEnvRestoreLines(),
    ...buildPosixHookPayloadCapture(),
    ...buildPosixHookSpoolLines('dsh'),
    // Refresh endpoint credentials for PTYs that outlive an Orca restart.
    'if [ -n "$ORCA_AGENT_HOOK_ENDPOINT" ] && [ -r "$ORCA_AGENT_HOOK_ENDPOINT" ]; then',
    '  . "$ORCA_AGENT_HOOK_ENDPOINT" 2>/dev/null || :',
    'fi',
    'if [ -z "$ORCA_AGENT_HOOK_PORT" ] || [ -z "$ORCA_AGENT_HOOK_TOKEN" ] || [ -z "$ORCA_PANE_KEY" ]; then',
    '  spool_hook_event',
    '  exit 0',
    'fi',
    ...buildPosixAgentHookPostCommand('dsh').map((line, index, lines) =>
      index === lines.length - 1 ? `${line} >/dev/null 2>&1 || spool_hook_event` : line
    ),
    'exit 0',
    ''
  ].join('\n')
}

/** Distinguish absent files ('') from unreadable files (null). */
function readTextOrAbsent(path: string): string | null {
  try {
    return readFileSync(path, 'utf-8')
  } catch (error) {
    return isDefinitiveAbsence(error) ? '' : null
  }
}

function parseJsonOrNull(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

function writePatchText(configPath: string, text: string): void {
  mkdirSync(dirname(configPath), { recursive: true })
  // Reuse atomic replacement and backups while preserving owner-only permissions.
  writeHooksJson(configPath, {}, { serialized: text, preserveMode: true })
}

type LegacyRelativeDshTarget = { configPath: string; baseDir: string }
type LegacyPatchReadResult =
  | { kind: 'skip' }
  | { kind: 'unreadable' }
  | { kind: 'text'; text: string }

function normalizePathForCompare(filePath: string): string {
  const resolved = resolve(filePath)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function resolveLegacyRelativeDshTarget(): LegacyRelativeDshTarget | null {
  const trimmed = process.env.DSH_HOME?.trim() ?? ''
  if (!trimmed || trimmed.includes('\0') || isAbsolute(trimmed)) {
    return null
  }
  try {
    const cwd = process.cwd()
    const configPath = resolve(trimmed, 'cordis.patch.yml')
    const configDrive = process.platform === 'win32' ? /^([a-zA-Z]:)/.exec(configPath)?.[1] : null
    const baseDir =
      configDrive && configDrive.toLowerCase() !== cwd.slice(0, 2).toLowerCase()
        ? resolve(configDrive)
        : cwd
    return { configPath, baseDir }
  } catch {
    return null
  }
}

function errorCode(error: unknown): string | undefined {
  return error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
    ? error.code
    : undefined
}

async function readLegacyRelativeDshPatch({
  configPath,
  baseDir
}: LegacyRelativeDshTarget): Promise<LegacyPatchReadResult> {
  const relDir = relative(baseDir, dirname(configPath))
  if (isAbsolute(relDir)) {
    return { kind: 'skip' }
  }
  if (relDir) {
    let current = baseDir
    for (const segment of relDir.split(sep)) {
      if (!segment || segment === '.') {
        continue
      }
      if (segment === '..') {
        current = dirname(current)
        continue
      }
      current = join(current, segment)
      try {
        const stat = await lstat(current)
        if (stat.isSymbolicLink() || !stat.isDirectory()) {
          return { kind: 'skip' }
        }
      } catch (error) {
        return isDefinitiveAbsence(error) ? { kind: 'skip' } : { kind: 'unreadable' }
      }
    }
  }

  try {
    const stat = await lstat(configPath)
    if (stat.isSymbolicLink() || !stat.isFile()) {
      return { kind: 'skip' }
    }
  } catch (error) {
    return isDefinitiveAbsence(error) ? { kind: 'skip' } : { kind: 'unreadable' }
  }

  if (typeof constants.O_NOFOLLOW === 'number' && constants.O_NOFOLLOW !== 0) {
    let handle: FileHandle | undefined
    try {
      handle = await open(
        configPath,
        constants.O_RDONLY | constants.O_NOFOLLOW | (constants.O_NONBLOCK ?? 0)
      )
      if (!(await handle.stat()).isFile()) {
        return { kind: 'skip' }
      }
      return { kind: 'text', text: await handle.readFile('utf-8') }
    } catch (error) {
      const code = errorCode(error)
      if (isDefinitiveAbsence(error) || code === 'ELOOP' || code === 'EMLINK') {
        return { kind: 'skip' }
      }
      return { kind: 'unreadable' }
    } finally {
      await handle?.close().catch(() => undefined)
    }
  }

  try {
    return { kind: 'text', text: await readFile(configPath, 'utf-8') }
  } catch (error) {
    return isDefinitiveAbsence(error) ? { kind: 'skip' } : { kind: 'unreadable' }
  }
}

function matchesManagedHooksPath(pointer: string | undefined, managedHooksPath: string): boolean {
  return Boolean(
    pointer &&
    isAbsolute(pointer) &&
    normalizePathForCompare(pointer) === normalizePathForCompare(managedHooksPath)
  )
}

/** Strip pre-#102994 Orca blocks from a legacy relative DSH_HOME before deleting dsh-hooks.json. */
async function removeLegacyRelativeDshPatch(
  canonicalConfigPath: string,
  managedHooksPath: string
): Promise<AgentHookInstallStatus | null> {
  const target = resolveLegacyRelativeDshTarget()
  if (
    !target ||
    normalizePathForCompare(target.configPath) === normalizePathForCompare(canonicalConfigPath)
  ) {
    return null
  }
  const legacyRead = await readLegacyRelativeDshPatch(target)
  if (legacyRead.kind === 'skip') {
    return null
  }
  if (legacyRead.kind === 'unreadable') {
    return unreadablePatch(target.configPath)
  }
  const pointer = readManagedDshHooksConfigPath(legacyRead.text)
  if (!matchesManagedHooksPath(pointer, managedHooksPath)) {
    return null
  }
  const { text: nextText, changed } = removeManagedDshPatch(legacyRead.text)
  if (!changed) {
    return null
  }
  try {
    await writeHooksJsonAsync(
      target.configPath,
      {},
      {
        serialized: nextText,
        expectedRaw: legacyRead.text,
        replaceLink: true
      }
    )
  } catch (error) {
    if (error instanceof ConcurrentFileEditError) {
      return {
        ...status(
          target.configPath,
          'error',
          'The DSH home patch file changed while removing Orca hooks'
        ),
        failureKind: 'race'
      }
    }
    throw error
  }
  return null
}

/** Detect surviving pre-#102994 Orca blocks in a legacy relative DSH_HOME while dsh-hooks.json remains on disk. */
async function readLegacyRelativeDshStatus(
  canonicalConfigPath: string,
  managedHooksPath: string,
  managedText: string
): Promise<AgentHookInstallStatus | null> {
  const target = resolveLegacyRelativeDshTarget()
  if (
    !target ||
    normalizePathForCompare(target.configPath) === normalizePathForCompare(canonicalConfigPath)
  ) {
    return null
  }
  const legacyRead = await readLegacyRelativeDshPatch(target)
  if (legacyRead.kind === 'skip') {
    return null
  }
  if (legacyRead.kind === 'unreadable') {
    return unreadablePatch(target.configPath)
  }
  const pointer = readManagedDshHooksConfigPath(legacyRead.text)
  if (!matchesManagedHooksPath(pointer, managedHooksPath)) {
    return null
  }
  const present = readManagedDshHookEvents(
    parseJsonOrNull(managedText),
    getDshManagedCommandMatcher()
  )
  if (present.size === 0) {
    return null
  }
  const missing = DSH_HOOK_EVENTS.filter((event) => !present.has(event))
  if (missing.length === 0) {
    const { detail } = await checkDshHookPackages(dirname(target.configPath))
    return status(target.configPath, detail === null ? 'installed' : 'partial', detail, true)
  }
  return status(
    target.configPath,
    'partial',
    `Managed hook missing for events: ${missing.join(', ')}`,
    true
  )
}

const FLOW_STYLE_DETAIL =
  'The DSH home patch is a flow-style sequence ([…]); rewrite it as a block sequence (one `- ` entry per line) so Orca can add its hooks without breaking it'

const WITHHELD_DETAIL =
  'Orca keeps its hooks out of the DSH patch until then: afterwards, restart Orca on this machine to add them.'

function status(
  configPath: string,
  state: AgentHookInstallState,
  detail: string | null,
  managedHooksPresent = false
): AgentHookInstallStatus {
  return { agent: 'dsh', state, configPath, managedHooksPresent, detail }
}

function unreadablePatch(configPath: string): AgentHookInstallStatus {
  return {
    ...status(configPath, 'error', 'Could not read the DSH home patch file'),
    failureKind: 'read'
  }
}

async function buildStatus(
  patchText: string,
  managedHooksPath: string,
  managedText: string | null,
  configPath: string,
  checkPackages: () => Promise<DshHookPackagesCheck>
): Promise<AgentHookInstallStatus> {
  if (managedText === null) {
    return status(configPath, 'error', 'Could not read Orca managed hooks file')
  }
  // Check refusal first: an absent managed pointer would otherwise hide the actionable error.
  if (isDshPatchFileUnappendable(patchText)) {
    return status(configPath, 'error', FLOW_STYLE_DETAIL)
  }
  const present = readManagedDshHookEvents(
    parseJsonOrNull(managedText),
    getDshManagedCommandMatcher()
  )
  const missing = DSH_HOOK_EVENTS.filter((event) => !present.has(event))
  const pointer = readManagedDshHooksConfigPath(patchText)
  if (pointer === undefined && missing.length === 0) {
    const packages = await checkPackages()
    if (packages.noProfileCanLoad) {
      return status(configPath, 'partial', `${packages.detail} ${WITHHELD_DETAIL}`, true)
    }
  }
  if (pointer !== managedHooksPath) {
    return status(
      configPath,
      'not_installed',
      pointer === undefined
        ? null
        : `The Orca patch block points at ${pointer}, not the Orca managed hooks file`
    )
  }
  if (missing.length === 0) {
    // Orca's files alone do not activate the row: DSH must also load the package it names.
    const { detail } = await checkPackages()
    return status(configPath, detail === null ? 'installed' : 'partial', detail, true)
  }
  return present.size === 0
    ? status(configPath, 'not_installed', null)
    : status(configPath, 'partial', `Managed hook missing for events: ${missing.join(', ')}`, true)
}

/** Installs hooks as an Orca-owned block in the DSH patch layer; user entries outside it are preserved. */
export class DshHookService {
  async refreshManagedScripts(): Promise<void> {
    await refreshManagedScriptIfPresent(getDshManagedScriptPath(), getManagedScript())
  }

  async getStatus(
    checkPackages = () => checkDshHookPackages(getDshHome())
  ): Promise<AgentHookInstallStatus> {
    const configPath = getDshConfigPath()
    const patchText = readTextOrAbsent(configPath)
    if (patchText === null) {
      return unreadablePatch(configPath)
    }
    const managedHooksPath = getDshManagedHooksPath()
    const managedText = readTextOrAbsent(managedHooksPath)
    const canonical = await buildStatus(
      patchText,
      managedHooksPath,
      managedText,
      configPath,
      checkPackages
    )
    if (
      canonical.state !== 'error' &&
      readManagedDshHooksConfigPath(patchText) !== managedHooksPath &&
      managedText
    ) {
      const legacy = await readLegacyRelativeDshStatus(configPath, managedHooksPath, managedText)
      if (legacy) {
        return legacy
      }
    }
    return canonical
  }

  async install(options?: {
    shouldContinue?: () => boolean
    launchSettings?: CommandOverrideSettings
  }): Promise<AgentHookInstallStatus> {
    // Finish awaiting before reading the patch, so a user's save cannot land between read and write.
    const packages = await checkDshHookPackages(getDshHome(), options?.launchSettings)
    if (options?.shouldContinue?.() === false) {
      return await this.getStatus(async () => packages)
    }
    const configPath = getDshConfigPath()
    const patchText = readTextOrAbsent(configPath)
    if (patchText === null) {
      return unreadablePatch(configPath)
    }
    const scriptPath = getDshManagedScriptPath()
    const managedHooksPath = getDshManagedHooksPath()
    // Publish dependencies before the patch layer so it cannot reference missing files.
    writeManagedScript(scriptPath, getManagedScript())
    writeHooksJson(
      managedHooksPath,
      { hooks: {} },
      { serialized: buildDshManagedHooksFile(getDshManagedCommand(scriptPath)) }
    )
    // DSH warns about a row it cannot import, so Orca's block stays out while no profile can load it.
    const nextText = packages.noProfileCanLoad
      ? removeManagedDshPatch(patchText).text
      : applyManagedDshPatch(patchText, managedHooksPath)
    if (nextText === null) {
      return status(configPath, 'error', FLOW_STYLE_DETAIL)
    }
    if (nextText !== patchText) {
      writePatchText(configPath, nextText)
    }
    return await this.getStatus(async () => packages)
  }

  async installRemote(sftp: SFTPWrapper, remoteHome: string): Promise<AgentHookInstallStatus> {
    const remoteConfigPath = getDshRemoteConfigPath(remoteHome)
    const remoteScriptPath = `${remoteHome.replace(/\/$/, '')}/.orca/agent-hooks/dsh-hook.sh`
    const remoteManagedHooksPath = getDshRemoteManagedHooksPath(remoteHome)
    try {
      const body = (await readTextFileRemote(sftp, remoteConfigPath)) ?? ''
      await writeManagedScriptRemote(sftp, remoteScriptPath, getManagedScript('posix'))
      await writeTextFileRemoteAtomic(
        sftp,
        remoteManagedHooksPath,
        buildDshManagedHooksFile(getDshRemoteManagedCommand(remoteScriptPath))
      )
      const nextText = applyManagedDshPatch(body, remoteManagedHooksPath)
      if (nextText === null) {
        return status(remoteConfigPath, 'error', FLOW_STYLE_DETAIL)
      }
      await writeTextFileRemoteAtomic(sftp, remoteConfigPath, nextText)
      const remoteDshHome = `${remoteHome.replace(/\/$/, '')}/.dsh`
      const { detail } = await checkRemoteDshHookPackages(sftp, remoteDshHome)
      return status(remoteConfigPath, detail === null ? 'installed' : 'partial', detail, true)
    } catch (err) {
      return status(remoteConfigPath, 'error', errorMessage(err))
    }
  }

  async remove(): Promise<AgentHookInstallStatus> {
    const configPath = getDshConfigPath()
    const patchText = readTextOrAbsent(configPath)
    if (patchText === null) {
      return unreadablePatch(configPath)
    }
    const { text: nextText, changed } = removeManagedDshPatch(patchText)
    if (changed) {
      writePatchText(configPath, nextText)
    }
    const managedHooksPath = getDshManagedHooksPath()
    const legacyError = await removeLegacyRelativeDshPatch(configPath, managedHooksPath)
    if (legacyError) {
      return legacyError
    }
    rmSync(managedHooksPath, { force: true })
    return await this.getStatus()
  }
}

export const dshHookService = new DshHookService()
