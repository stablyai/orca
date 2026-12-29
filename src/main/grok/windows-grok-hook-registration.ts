import { createHash } from 'node:crypto'
import { readFile, realpath, rm, stat } from 'node:fs/promises'
import { dirname } from 'node:path'
import { isFileMissing } from '#shared/errors/errno-code'
import { lock } from '#shared/filesystem/file-lock'
import type { HooksConfig } from '../agent-hooks/installation/configuration/hook-config-schema'
import { writeHooksJsonAsync } from '../agent-hooks/installation/configuration/hooks-json-write-async'
import { scriptStillExists } from '../agent-hooks/installation/scripts/managed-hook-script-refresh'
import { ConcurrentFileEditError } from '../filesystem/concurrent-file-edit-guard'
import { durableWriteTempPath, writeFileDurableIfCurrent } from '../filesystem/durable-file-write'
import { fileStatSignature } from '../filesystem/file-stat-signature'
import { buildInstalledGrokConfig } from './grok-hook-config'
import { readGrokHookConfigSnapshot } from './grok-hook-config-file'
import { registerGrokHookOwner, unregisterGrokHookOwner } from './grok-hook-owners'
import {
  getGrokManagedCommand,
  getGrokManagedScriptFileName,
  getGrokManagedScriptPath
} from './grok-hook-script'

// All desktop instances share the script and the lifetime of this Windows registration.
const registrationPath = () => `${getGrokManagedScriptPath()}.registration`
const digest = (...values: unknown[]) =>
  createHash('sha256').update(JSON.stringify(values)).digest('hex')

async function readRegistration(): Promise<string | null> {
  try {
    return await readFile(registrationPath(), 'utf8')
  } catch (error) {
    if (isFileMissing(error)) {
      return null
    }
    throw error
  }
}

// Keep a second desktop from seeing a half-finished pause. Fresh homes get no lock or directories.
export async function withWindowsGrokRegistration<T>(run: () => Promise<T>): Promise<T> {
  if (process.platform !== 'win32' || !(await scriptStillExists(registrationPath()))) {
    return run()
  }
  const release = await lock(registrationPath(), {
    retries: { retries: 20, minTimeout: 10, maxTimeout: 100, maxRetryTime: 1_200 }
  })
  try {
    return await run()
  } finally {
    await release()
  }
}

async function replaceRegistration(previous: string | null, next: string): Promise<boolean> {
  const path = registrationPath()
  return await writeFileDurableIfCurrent(
    durableWriteTempPath(path),
    path,
    next,
    async () => (await readRegistration()) === previous,
    0o600
  )
}

export async function rememberWindowsGrokLaunch(configPath: string): Promise<void> {
  const previous = await readRegistration()
  const active = digest(configPath)
  if (previous !== active) {
    await replaceRegistration(previous, active)
  }
}

export async function forgetWindowsGrokLaunch(): Promise<void> {
  await rm(registrationPath(), { force: true })
}

// Bind the pause to both generations, including the identity of the surviving file or directory.
async function pauseKey(
  configPath: string,
  active: HooksConfig,
  cleaned: string | null
): Promise<string> {
  const target = await realpath(cleaned === null ? dirname(configPath) : configPath)
  const file = await stat(target, { bigint: true })
  const identity =
    cleaned === null ? [file.dev, file.ino, file.birthtimeNs].join(':') : fileStatSignature(file)
  return digest(target, identity, cleaned, active.hooks)
}

export async function pauseWindowsGrokRegistration(
  configPath: string,
  active: HooksConfig,
  cleaned: string | null
): Promise<void> {
  const key = digest(configPath)
  if ((await readRegistration()) === key) {
    await replaceRegistration(key, `${key}:${await pauseKey(configPath, active, cleaned)}`)
  }
}

export async function resumeWindowsGrokRegistration(
  configPath: string,
  enabled: () => boolean
): Promise<void> {
  const registration = await readRegistration()
  const key = digest(configPath)
  if (!registration || !enabled()) {
    return
  }
  if (registration === key) {
    if ((await scriptStillExists(configPath)) && enabled()) {
      await registerGrokHookOwner()
    }
    return
  }
  if (!registration.startsWith(`${key}:`)) {
    return
  }
  const { config, raw } = await readGrokHookConfigSnapshot(configPath)
  if (!config) {
    await replaceRegistration(registration, '')
    return
  }
  buildInstalledGrokConfig(
    config,
    getGrokManagedCommand(getGrokManagedScriptPath()),
    getGrokManagedScriptFileName()
  )
  if (registration !== `${key}:${await pauseKey(configPath, config, raw)}`) {
    // A subsequent deletion of the user's edit must not turn into a restore.
    await replaceRegistration(registration, '')
    return
  }
  if (!enabled()) {
    return
  }
  await registerGrokHookOwner()
  try {
    if (
      !(await writeHooksJsonAsync(configPath, config, {
        expectedRaw: raw,
        shouldContinue: enabled
      }))
    ) {
      await unregisterGrokHookOwner()
      return
    }
  } catch (error) {
    await unregisterGrokHookOwner()
    if (error instanceof ConcurrentFileEditError) {
      await replaceRegistration(registration, '')
      return
    }
    throw error
  }
  await replaceRegistration(registration, key)
}
