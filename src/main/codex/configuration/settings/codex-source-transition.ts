import { lstatSync, readlinkSync, statSync } from 'node:fs'
import { join } from 'node:path'
import {
  recoverInterruptedGuardedFileOperation,
  writeFileAtomicallyIfUnchanged
} from '../../../filesystem/atomic-file-publication'
import { observe, observeAgentStateFile } from '../codex-path-observation'
import {
  getCodexSettingsBaselinePath,
  observeCodexSettingsBaseline,
  type CodexSource
} from './config-settings-baseline'
import { snapshotCodexRuntimeSettingsBaseline } from './config-settings-promotion'
import { syncSystemConfigIntoManagedCodexHomeUnsafe } from './codex-config-mirror'
import { readMcpServerTomlOwnership } from '../toml/config-toml-mcp-servers'
import {
  CODEX_SYSTEM_RESOURCE_ENTRIES,
  linkTargetsMatch,
  linkSystemCodexResource,
  removeCopiedResourceIfOwned,
  removeSymlinkedResourceIfOwned
} from '../homes/codex-home-paths'
import {
  recoverResourceCopy,
  targetIsOwnedFallbackCopy
} from '../homes/codex-managed-home-resource-copy-marker'
import { syncSystemCodexRulesIntoManagedHome } from '../homes/codex-managed-home-rules'
import {
  historyLinkNames,
  retargetHistory
} from '../../history/shared-store/codex-history-source-change'
import { invalidateCodexRuntimeHookTrustProvenance } from '../../trust/hooks/hook-trust-promotion'
import { writeCodexRuntimeUserHookRefreshEffects } from '../../hooks/installation/codex-hook-refresh-effects'
import { writeCodexHookInstallEffects } from '../../hooks/installation/codex-hook-install-effects'
import type { CodexHookHashes } from '../../trust/hooks/codex-hook-trust-derivation'
import { reportCodexConfigSyncOutcome } from './config-sync-stall'

export type CodexSourceChange = {
  runtimeHomePath: string
  legacy: CodexSource
  selected: CodexSource
  isCurrent: () => boolean
  history?: { shared: boolean; indexPendingDir: string; sqliteOverride: boolean }
  hashes?: CodexHookHashes
}

function read(path: string): string | null {
  const file = observeAgentStateFile(path)
  if (file.kind === 'indeterminate') {
    throw file.error
  }
  return file.kind === 'present' ? file.value : null
}

function link(path: string): string | null {
  const entry = observe(() => lstatSync(path))
  if (entry.kind === 'indeterminate') {
    throw entry.error
  }
  return entry.kind === 'present' && entry.value.isSymbolicLink() ? readlinkSync(path) : null
}

// Called in the home's preparation queue before any of its individual writers.
export async function reconcileCodexSource(
  change: CodexSourceChange
): Promise<'unchanged' | 'committed' | 'pending'> {
  const { runtimeHomePath: home, legacy, selected, history } = change
  const path = getCodexSettingsBaselinePath(home)
  const toml = join(home, 'config.toml')
  const systemConfigPath = join(selected.path, 'config.toml')
  try {
    recoverInterruptedGuardedFileOperation(path)
    const raw = read(path)
    const state = observeCodexSettingsBaseline(home)
    if (
      state.kind === 'indeterminate' ||
      (state.kind === 'absent' && raw !== null) ||
      read(path) !== raw
    ) {
      return 'pending'
    }
    const baseline = state.kind === 'present' ? state.baseline : null
    const old = baseline?.source ?? legacy
    if (!baseline?.pending && old.identity === selected.identity) {
      return 'unchanged'
    }
    recoverInterruptedGuardedFileOperation(toml)
    const source = selected.identity === legacy.identity ? undefined : selected
    const config = read(systemConfigPath) ?? ''
    const hooks = read(join(selected.path, 'hooks.json'))
    const runtime = read(toml)
    const mcp = readMcpServerTomlOwnership(config)
    const existing = readMcpServerTomlOwnership(runtime ?? '')
    const owned = new Set([
      ...(baseline?.mcpServers ?? []),
      ...(baseline?.pending?.mcpServers ?? [])
    ])
    const privateNames = [...existing.names].filter((name) => !owned.has(name))
    if (
      !baseline?.mcpServerRoot &&
      (existing.ownsRoot || privateNames.some((name) => mcp.ownsRoot || mcp.names.has(name)))
    ) {
      throw new Error('Cannot replace private MCP servers')
    }
    const previous = baseline?.pending?.pendingSources ?? []
    const origins = [old, ...previous]
    const excluded = new Set(baseline?.excludedLinks)
    const historyNames = history ? historyLinkNames(home) : []
    const links = new Map<string, string>()
    for (const name of [...CODEX_SYSTEM_RESOURCE_ENTRIES, ...historyNames]) {
      const target = link(join(home, name))
      if (!target) {
        continue
      }
      if (!origins.some((s) => linkTargetsMatch(target, join(s.path, name)))) {
        excluded.add(name)
      }
      if (!excluded.has(name)) {
        links.set(name, target)
      }
    }
    const pendingSources = previous.some((s) => s.identity === selected.identity)
      ? previous
      : [...previous, selected]
    const pending = {
      pendingSources,
      mcpServers: [...new Set([...(baseline?.pending?.mcpServers ?? []), ...mcp.names])]
    }
    const excludedLinks = [...excluded]
    const bytes = `${JSON.stringify(
      {
        ...(raw ? JSON.parse(raw) : { version: 3, settings: {}, mcpServers: [] }),
        excludedLinks,
        pending
      },
      null,
      2
    )}\n`
    if (!change.isCurrent() || !writeFileAtomicallyIfUnchanged(path, raw, bytes, { mode: 0o600 })) {
      return 'pending'
    }
    if (history && !(await retargetHistory(change, history, links, historyNames, excluded))) {
      return 'pending'
    }
    if (!change.isCurrent() || read(path) !== bytes || (read(systemConfigPath) ?? '') !== config) {
      return 'pending'
    }
    for (const name of CODEX_SYSTEM_RESOURCE_ENTRIES) {
      if (excluded.has(name)) {
        continue
      }
      const target = join(home, name)
      const next = join(selected.path, name)
      recoverResourceCopy(home, name)
      const before = links.get(name)
      if (link(target) !== (before ?? null)) {
        return 'pending'
      }
      if (
        before &&
        !linkTargetsMatch(before, next) &&
        !removeSymlinkedResourceIfOwned(target, before)
      ) {
        return 'pending'
      }
      for (const origin of origins) {
        const previousPath = join(origin.path, name)
        if (
          !linkTargetsMatch(previousPath, next) &&
          targetIsOwnedFallbackCopy(target, home, name, previousPath)
        ) {
          removeCopiedResourceIfOwned(target, home, name, previousPath)
        }
      }
      const managed =
        observe(() => lstatSync(target)).kind === 'absent' ||
        targetIsOwnedFallbackCopy(target, home, name, next)
      linkSystemCodexResource(selected.path, home, name, { transition: true })
      const wanted = observe(() => statSync(next))
      if (
        wanted.kind === 'indeterminate' ||
        (wanted.kind === 'absent' && link(target)) ||
        (managed &&
          wanted.kind === 'present' &&
          !linkTargetsMatch(link(target) ?? '', next) &&
          !targetIsOwnedFallbackCopy(target, home, name, next))
      ) {
        return 'pending'
      }
    }
    syncSystemCodexRulesIntoManagedHome(selected.path, home, true)
    invalidateCodexRuntimeHookTrustProvenance(home)
    const homes = { runtimeHomePath: home, systemHomePath: selected.path, source }
    const mirror = syncSystemConfigIntoManagedCodexHomeUnsafe(
      homes,
      {
        conflicts: new Map(),
        runtimeValuesToPreserve: new Map(),
        mirroredMcpServers: owned,
        mirroredMcpServerRoot: baseline?.mcpServerRoot ?? false
      },
      config
    )
    if (mirror.status !== 'mirrored') {
      return 'pending'
    }
    const result = change.hashes
      ? writeCodexHookInstallEffects(home, change.hashes, homes)
      : writeCodexRuntimeUserHookRefreshEffects(home, homes)
    if (
      result.kind !== 'written' ||
      !result.complete ||
      read(join(selected.path, 'hooks.json')) !== hooks ||
      !change.isCurrent() ||
      (read(systemConfigPath) ?? '') !== config
    ) {
      return 'pending'
    }
    return snapshotCodexRuntimeSettingsBaseline(home, {
      expectedPending: bytes,
      source,
      excludedLinks,
      mirroredRegistrations: true,
      mirroredMcpServers: mirror.mirroredMcpServerNames,
      mirroredMcpServerRoot: mirror.mirroredMcpServerRoot
    })
      ? 'committed'
      : 'pending'
  } catch (error) {
    reportCodexConfigSyncOutcome(
      home,
      {
        state: 'stalled',
        reason: 'managed-home-unavailable',
        systemConfigPath,
        managedStatePath: path
      },
      error
    )
    return 'pending'
  }
}
