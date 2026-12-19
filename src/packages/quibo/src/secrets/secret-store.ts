import { readFile } from 'node:fs/promises'
import { runProcess } from '@orca/process-host'
import type { SecretRef } from '../hub/schema'

type KeychainItem = { service: string; account?: string }

export type SecretCommandRunner = (spec: {
  program: string
  args: string[]
  timeoutMs: number
}) => Promise<{ code: number | null; stdout: string }>

export type SecretStoreOptions = {
  env?: NodeJS.ProcessEnv
  platform?: NodeJS.Platform
  run?: SecretCommandRunner
}

export function readEnvFileValue(contents: string, key: string): string | undefined {
  const match = new RegExp(`^\\s*(?:export\\s+)?${key}\\s*=\\s*(.*?)\\s*$`, 'm').exec(contents)
  return match?.[1].replace(/^(["'])(.*)\1$/, '$2') || undefined
}

// Reads only, so a secret never reaches argv.
function lookupCommand({ service, account }: KeychainItem, platform: NodeJS.Platform) {
  if (platform === 'darwin') {
    const who = account ? ['-a', account] : []
    return {
      program: '/usr/bin/security',
      args: ['find-generic-password', '-s', service, ...who, '-w']
    }
  }
  if (platform === 'linux') {
    const who = account ? ['account', account] : []
    return { program: 'secret-tool', args: ['lookup', 'service', service, ...who] }
  }
  return undefined
}

async function readOsSecret(
  item: KeychainItem,
  { platform = process.platform, run = runProcess }: SecretStoreOptions
): Promise<string | undefined> {
  const command = lookupCommand(item, platform)
  if (!command) {
    return undefined
  }
  try {
    const result = await run({ ...command, timeoutMs: 5000 })
    return result.code === 0 ? result.stdout.trim() || undefined : undefined
  } catch {
    // Missing tool, locked store or timeout; the cause is dropped because it may carry output.
    return undefined
  }
}

async function readFileSecret({ envFile, key }: { envFile: string; key: string }) {
  return readEnvFileValue(await readFile(envFile, 'utf8').catch(() => ''), key)
}

/** Reads only the places the ref names; `what` labels the error. */
export async function resolveSecret(
  ref: SecretRef,
  what: string,
  options: SecretStoreOptions = {}
): Promise<string> {
  let value: string | undefined
  let source: string
  if ('env' in ref) {
    source = `env var ${ref.env}`
    value = (options.env ?? process.env)[ref.env]?.trim()
  } else if ('keychain' in ref) {
    source = `keychain item ${ref.keychain.service}`
    value = await readOsSecret(ref.keychain, options)
    if (!value && ref.fallback) {
      source += ` or key ${ref.fallback.key} of ${ref.fallback.envFile}`
      value = await readFileSecret(ref.fallback)
    }
  } else {
    source = `key ${ref.key} of ${ref.envFile}`
    value = await readFileSecret(ref)
  }
  if (!value) {
    throw new Error(`No ${what} in ${source}`)
  }
  return value
}
