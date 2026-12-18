import { createHash } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { parse as parseToml } from 'smol-toml'
import {
  getTomlSections,
  isRuntimeProjectTomlSection,
  joinTomlBlocks
} from '../../configuration/toml/config-toml-runtime-owned-sections'
import { findProjectTrustLevelEntries } from '../../trust/toml/config-toml-project-trust-level'

let lastConfig: { raw: string; digest: string } | undefined

export function isolatedCatalogConfigDigest(bytes: Buffer): string {
  const raw = createHash('sha256').update(bytes).digest('hex')
  if (lastConfig?.raw === raw) {
    return lastConfig.digest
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
    lastConfig = { raw, digest }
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
