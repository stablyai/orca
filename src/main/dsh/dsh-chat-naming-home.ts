import { copyFile, lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative } from 'node:path'
import { isScalar, parseDocument, visit } from 'yaml'
import type { AcpLaunchSpec, AcpTextTaskHome } from '../acp/launch/acp-launch-contract'
import {
  isLegacyAgentSessionAccountHome,
  type AgentSessionAccountHome
} from '../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { findManagedDshPatchRegion } from './dsh-home-patch'
import { buildDshTextTaskIsolationPatch, buildDshToolsGuardModule } from './dsh-text-task-patch'

const HOOK_PATCH_FILES = new Set(['cordis.patch.yml', join('profiles', 'acp', 'cordis.patch.yml')])

const READ_ONLY_CONFIG_PATHS: readonly string[] = [
  '.credentials.yaml',
  '.env',
  'cordis.patch.yml',
  'settings.yml',
  join('storages', 'settings.json'),
  join('profiles', 'acp', 'cordis.patch.yml'),
  join('profiles', 'acp', 'package.json')
]

function isContainedInside(root: string, target: string): boolean {
  const rel = relative(root, target)
  return rel !== '..' && !rel.startsWith('..\\') && !rel.startsWith('../') && !isAbsolute(rel)
}

function hasOrcaAgentHooksEntry(cordisPatchText: string | null): boolean {
  if (cordisPatchText === null) {
    return false
  }
  if (findManagedDshPatchRegion(cordisPatchText) !== null) {
    return true
  }
  let hasParseErrors = false
  let found = false
  try {
    const doc = parseDocument(cordisPatchText)
    hasParseErrors = doc.errors.length > 0
    visit(doc, {
      Pair(_key, pair) {
        if (
          isScalar(pair.key) &&
          pair.key.value === 'id' &&
          isScalar(pair.value) &&
          pair.value.value === 'orca-agent-hooks'
        ) {
          found = true
          return visit.BREAK
        }
        return undefined
      }
    })
  } catch {
    hasParseErrors = true
  }
  if (found) {
    return true
  }
  return hasParseErrors && /(?:^|[{,\s])id:\s*['"]?orca-agent-hooks['"]?\b/m.test(cordisPatchText)
}

async function copyContainedRegularFile(
  resolvedSourceRoot: string,
  sourcePath: string,
  destPath: string
): Promise<boolean> {
  const entry = await lstat(sourcePath).catch(() => null)
  if (!entry || entry.isSymbolicLink() || !entry.isFile()) {
    return false
  }
  const resolvedSource = await realpath(sourcePath).catch(() => null)
  if (!resolvedSource || !isContainedInside(resolvedSourceRoot, resolvedSource)) {
    return false
  }
  await mkdir(dirname(destPath), { recursive: true, mode: 0o700 })
  await copyFile(resolvedSource, destPath)
  return true
}

/** Stages a disposable DSH_HOME with read-only config/auth and a tool-free guard so chat naming never writes to the user's home. */
export async function prepareDshNamingHome(
  chatHomePath: string,
  folder: string,
  guardPath: string,
  patchPath: string
): Promise<boolean> {
  const resolvedRoot = await realpath(chatHomePath).catch(() => null)
  const patchTexts: string[] = []
  if (resolvedRoot) {
    for (const rel of READ_ONLY_CONFIG_PATHS) {
      const sourcePath = join(chatHomePath, rel)
      const destPath = join(folder, rel)
      const copied = await copyContainedRegularFile(resolvedRoot, sourcePath, destPath)
      if (copied && HOOK_PATCH_FILES.has(rel)) {
        const text = await readFile(destPath, 'utf8').catch(() => null)
        if (text !== null) {
          patchTexts.push(text)
        }
      }
    }
  }
  await writeFile(
    guardPath,
    buildDshToolsGuardModule({
      allowReadOnly: false,
      provideName: 'orcaNamingGuard',
      denialMessage: 'Tools are disabled during chat naming'
    }),
    { mode: 0o600 }
  )
  const patch = [
    ...buildDshTextTaskIsolationPatch({
      rootDirectory: folder,
      disableAgentHooks: patchTexts.some((text) => hasOrcaAgentHooksEntry(text)),
      disableTools: true
    }),
    { insert: [{ id: 'orca-naming-guard', name: guardPath }] },
    { id: 'acp', inject: ['acpAppStartup', 'orcaNamingGuard'] }
  ]
  await writeFile(patchPath, JSON.stringify(patch), { mode: 0o600 })
  return true
}

/** Disposable naming run home: isolates writes and disables tools while keeping the chat's read-only auth/config. */
export function dshChatNamingHome(
  dshSpec: AcpLaunchSpec,
  chatHome: AgentSessionAccountHome,
  folder: string
): AcpTextTaskHome | null {
  if (!isLegacyAgentSessionAccountHome(chatHome) || chatHome.variable !== 'DSH_HOME') {
    return null
  }
  const guardPath = join(folder, 'naming-guard.mjs')
  const patchPath = join(folder, 'naming.patch.json')
  return {
    home: { variable: 'DSH_HOME', path: folder },
    spec: {
      ...dshSpec,
      args: (options) => [...dshSpec.args(options), '--patch', patchPath]
    },
    admits: () => prepareDshNamingHome(chatHome.path, folder, guardPath, patchPath)
  }
}
