import { realpath, stat } from 'node:fs/promises'
import { basename, delimiter, isAbsolute, resolve } from 'node:path'
import { isRunnableCommandAsync } from '#shared/shell/command-resolution/cli-fs-reads'
import {
  getExecutableNames,
  normalizePathEntry
} from '#shared/shell/command-resolution/node-cli-command-resolution'
import { readWindowsDiscoveryPath } from '../../pty/environment/windows-app-path'
import { agentModelCatalogScriptEntry } from './agent-model-catalog-script-entry'

export type FileIdentity = {
  target: string
  size: number
  stamp: [string, number, number, number, number]
}
export type CommandStampInput = {
  command: string
  prefixArgs?: readonly string[]
  cwd: string
  env: NodeJS.ProcessEnv
}
export async function fileIdentity(path: string): Promise<FileIdentity | null> {
  try {
    const target = await realpath(path)
    const info = await stat(target)
    return {
      target,
      size: info.size,
      stamp: [target, info.ino, info.size, info.ctimeMs, info.mtimeMs]
    }
  } catch {
    return null
  }
}
export const stableStamp = ({ stamp }: FileIdentity): [string, number, number, number] => [
  stamp[0],
  stamp[1],
  stamp[2],
  stamp[4]
]
export async function resolveCommandPaths(
  input: CommandStampInput
): Promise<{ executable: string; script: string | undefined }> {
  let executable = resolve(input.cwd, input.command)
  if (!isAbsolute(input.command) && !/[\\/]/.test(input.command)) {
    const pathEnv = readWindowsDiscoveryPath(input.env) ?? input.env.PATH ?? input.env.Path ?? ''
    search: for (const entry of pathEnv.split(delimiter)) {
      const directory = normalizePathEntry(process.platform, entry)
      if (process.platform === 'win32' && !directory) {
        continue
      }
      for (const name of getExecutableNames(process.platform, input.command)) {
        const candidate = resolve(input.cwd, directory, name)
        if (await isRunnableCommandAsync(process.platform, candidate)) {
          executable = candidate
          break search
        }
      }
    }
  }
  const interpreter = basename(input.command)
    .replace(/\.exe$/i, '')
    .toLowerCase()
  const operand = agentModelCatalogScriptEntry(interpreter, input.prefixArgs ?? [])
  return { executable, script: operand ? resolve(input.cwd, operand) : undefined }
}
