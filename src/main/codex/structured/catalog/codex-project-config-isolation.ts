import { createHash } from 'node:crypto'
import { realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve as resolvePath } from 'node:path'
import { parse as parseToml } from 'smol-toml'
import { BoundedMap } from '../../../../shared/collections/bounded-map'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import { envWithPathRelativeTo } from '../../../../shared/shell/command-resolution/node-cli-command-resolution'
import {
  getSystemCodexHomePath,
  resolveOrcaManagedCodexHomePath
} from '../../configuration/homes/codex-home-paths'
import {
  getTomlSections,
  isRuntimeProjectTomlSection,
  joinTomlBlocks
} from '../../configuration/toml/config-toml-runtime-owned-sections'
import { readCodexTopLevelString } from '../../configuration/toml/config-toml-top-level-string'
import { findProjectTrustLevelEntries } from '../../trust/toml/config-toml-project-trust-level'
import { expandLeadingHomePath } from '../../../filesystem/home-path-expansion'
import { agentModelCatalogInputStamp } from '../../../native-chat/agent-model-catalog/agent-model-catalog-input-stamp'
import { codexModelProfileFiles } from './codex-configured-provider-models'

const configDigestCache = new BoundedMap<string, string>({ maxEntries: 8 })

export function isolatedCatalogConfigDigest(bytes: Buffer): string {
  const raw = createHash('sha256').update(bytes).digest('hex')
  const cached = configDigestCache.get(raw)
  if (cached !== undefined) {
    return cached
  }
  try {
    const config = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
    // Validate before removing trust lines. Keep every other value in its original spelling.
    parseToml(config)
    const sections = getTomlSections(config)
    const blocks = [config.split('\n', sections[0]?.start).join('\n')]
    for (const section of sections) {
      const trust = isRuntimeProjectTomlSection(section)
        ? findProjectTrustLevelEntries(section.block).find((entry) => entry.value !== null)
        : undefined
      if (!trust) {
        blocks.push(section.block)
        continue
      }
      const remaining =
        section.block.slice(0, trust.start) + section.block.slice(trust.end).replace(/^\r?\n/, '')
      if (
        remaining
          .split('\n')
          .slice(1)
          .some((line) => line.trim() && !line.trimStart().startsWith('#'))
      ) {
        blocks.push(remaining)
      }
    }
    const digest = createHash('sha256').update(joinTomlBlocks(blocks)).digest('hex')
    configDigestCache.set(raw, digest)
    return digest
  } catch {
    return raw
  }
}

/** `-c` arguments that keep Codex from loading `dir`'s project config, so a listing that must run
 *  there still reports only the account's catalog. Needs `project_root_markers=[]` so no folder
 *  above `dir` is read. Override keys split on dots, so the folders go in the value. A managed
 *  config that trusts the folder still wins. */
export async function codexProjectConfigIsolationArgs(dir: string): Promise<string[]> {
  const real = await realpath(dir).catch(() => dir)
  // Windows Codex tries an ASCII-lowercased key first; a saved "trusted" one would win.
  const spellings =
    process.platform === 'win32'
      ? [dir, real].map((folder) => folder.replace(/[A-Z]/g, (letter) => letter.toLowerCase()))
      : []
  const table = [...new Set([dir, real, ...spellings])]
    .map((folder) => `${JSON.stringify(folder)}={trust_level="untrusted"}`)
    .join(',')
  return ['-c', `projects={${table}}`]
}

export async function createCodexCatalogInputStamper(input: {
  command: string
  prefixArgs: readonly string[]
  cwd?: string
  listIn?: string
  launchDirectory?: string
  env: Record<string, string>
  environment?: NodeJS.ProcessEnv
  accountHomePath: string
  accountKind?: string
}) {
  const { accountHomePath } = input
  const isSharedMirror =
    normalizeRuntimePathForComparison(accountHomePath) ===
    normalizeRuntimePathForComparison(resolveOrcaManagedCodexHomePath())
  const isManagedAccount = !isSharedMirror && input.accountKind === 'managed'
  const systemHome = getSystemCodexHomePath()
  const systemConfigPath = join(
    isSharedMirror || isManagedAccount ? systemHome : accountHomePath,
    'config.toml'
  )
  const sourceHome = isSharedMirror ? systemHome : accountHomePath
  // Orca mirrors config.toml into a managed account but not named profiles, so it offers its own.
  const modelProfileFiles = await codexModelProfileFiles(sourceHome)
  const configFiles = [
    ...new Set([systemConfigPath, join(sourceHome, 'config.toml'), ...modelProfileFiles])
  ]
  const stampEnv = input.launchDirectory
    ? envWithPathRelativeTo(input.env, input.launchDirectory)
    : input.env
  const credentialFiles = (
    isSharedMirror ? [...new Set([systemHome, accountHomePath])] : [accountHomePath]
  ).map((home) => join(home, 'auth.json'))
  const compute = async (): Promise<{ stamp: string; systemConfig: Buffer | null }> => {
    let systemConfig: Buffer | null = null
    const stamp = await agentModelCatalogInputStamp({
      command: input.command,
      prefixArgs: input.prefixArgs,
      cwd: input.listIn ?? process.cwd(),
      env: stampEnv,
      configFiles,
      ...(input.cwd && input.listIn === input.cwd
        ? { configDigest: isolatedCatalogConfigDigest }
        : {}),
      onConfigFileRead: (file, bytes) => {
        if (file === systemConfigPath) {
          systemConfig = bytes
        }
      },
      // Codex resolves model_catalog_json against config.toml's folder (~ is profile on Windows).
      referencedFileFor: (bytes, file) => {
        const path = readCodexTopLevelString(bytes.toString('utf8'), 'model_catalog_json')
        const home =
          process.platform === 'win32' ? homedir() : (input.environment?.HOME ?? homedir())
        return path ? resolvePath(dirname(file), expandLeadingHomePath(path, home)) : undefined
      },
      credentialFiles,
      inspectInstallPackage: true
    })
    return { stamp, systemConfig }
  }
  const initial = await compute()
  return {
    isManagedAccount,
    modelProfileFiles,
    initialStamp: initial.stamp,
    stampAfterPrepare: async (): Promise<string | null> => {
      const next = await compute()
      if (initial.systemConfig === null && next.systemConfig === null) {
        const present = await stat(systemConfigPath).then(
          () => true,
          (error: NodeJS.ErrnoException) => error?.code !== 'ENOENT' && error?.code !== 'ENOTDIR'
        )
        return present ? null : next.stamp
      }
      const unchanged =
        initial.systemConfig !== null &&
        next.systemConfig !== null &&
        initial.systemConfig.equals(next.systemConfig)
      return unchanged ? next.stamp : null
    }
  }
}
