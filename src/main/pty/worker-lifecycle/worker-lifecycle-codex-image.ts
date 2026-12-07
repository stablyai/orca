import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { access, constants, realpath } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { z } from 'zod'
import { readNodeFileWithinLimit } from '../../../shared/file-content/node-bounded-file-reader'
import { resolveCommandOnLocalPath } from '../../ipc/command-path/command-path-resolver'
import { unsupported } from './worker-lifecycle-codex-command'

const LIMIT = 1024 * 1024
const packageInfo = lazyZodSchema(() =>
  z.object({
    name: z.literal('@openai/codex'),
    bin: z.object({ codex: z.literal('bin/codex.js') })
  })
)
export function pathIsSafe(path: string): boolean {
  return (
    isAbsolute(path) &&
    ![...path].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)
  )
}

export async function boundedText(path: string): Promise<string> {
  const { buffer } = await readNodeFileWithinLimit(path, LIMIT, { regularFileOnly: true })
  return buffer.toString('utf8')
}

async function machO(path: string): Promise<boolean> {
  await access(path, constants.X_OK)
  const { buffer: head } = await readNodeFileWithinLimit(path, 4, {
    regularFileOnly: true,
    window: { offset: 0, length: 4 }
  })
  return (
    head.length === 4 &&
    new Set([
      0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe, 0xbebafeca, 0xcafebabf, 0xbfbafeca
    ]).has(head.readUInt32BE())
  )
}

export async function nativeImage(
  entry: string,
  env: NodeJS.ProcessEnv,
  cwd: string
): Promise<{ nativePath: string; launchers: string[]; custodyPaths: string[] }> {
  const path = await realpath(entry)
  if (await machO(path)) {
    return { nativePath: path, launchers: [], custodyPaths: [entry, path] }
  }
  if (basename(path) !== 'codex.js' || basename(dirname(path)) !== 'bin') {
    unsupported()
  }
  const packageRoot = dirname(dirname(path))
  const metadata = packageInfo.safeParse(
    JSON.parse(await boundedText(join(packageRoot, 'package.json')))
  )
  const source = await boundedText(path)
  if (
    !metadata.success ||
    !source.startsWith('#!/usr/bin/env node\n') ||
    !source.includes('function findCodexExecutable()') ||
    !source.includes('const binaryPath = findCodexExecutable();')
  ) {
    unsupported()
  }
  if (process.arch !== 'arm64' && process.arch !== 'x64') {
    unsupported()
  }
  const platformPackage = `@openai/codex-darwin-${process.arch}`
  const triple = process.arch === 'arm64' ? 'aarch64-apple-darwin' : 'x86_64-apple-darwin'
  let vendor: string
  try {
    vendor = join(dirname(createRequire(path).resolve(`${platformPackage}/package.json`)), 'vendor')
  } catch {
    vendor = join(packageRoot, 'vendor')
  }
  const nativePath = await realpath(join(vendor, triple, 'bin', 'codex'))
  const node = await resolveCommandOnLocalPath('node', { env, cwd })
  if (!node || !pathIsSafe(node) || !(await machO(nativePath))) {
    unsupported()
  }
  const launcher = await realpath(node)
  if (!(await machO(launcher))) {
    unsupported()
  }
  return {
    nativePath,
    launchers: [launcher],
    custodyPaths: [
      entry,
      path,
      packageRoot,
      join(packageRoot, 'package.json'),
      vendor,
      nativePath,
      node,
      launcher
    ]
  }
}
