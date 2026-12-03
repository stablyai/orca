import { lstatSync, realpathSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { normalizeRuntimePathForComparison } from '../../../shared/file-access/cross-platform-path'
import {
  CLAUDE_HOOK_SETTINGS,
  OPENCLAUDE_HOOK_SETTINGS,
  getConfigPath,
  getManagedScriptFileName,
  getStatusLineScriptFileName,
  getStatusLineSlotState,
  type ClaudeCompatibleHookSettings
} from '../../claude/hooks/hook-settings'
import { createCodexHookFootprintReader } from '../../codex/hooks/reconciliation/codex-hook-footprint'
import { unwrapClaudeAsyncPermissionRequest } from '../../claude/hooks/claude-async-permission-request'
import { readLocalProviderHookFootprint } from './local-provider-hook-footprint'
import { readManagedHookScriptFootprint } from './managed-hook-script-footprint'
import { createManagedCommandMatcher } from './commands/managed-hook-command-matching'
import {
  combineAgentHookFootprints,
  readAgentHookFootprintDirectory,
  readAgentHookFootprintFile,
  type AgentHookFootprint
} from './agent-hook-footprint-file'
import {
  inspectHookEventRegistrations,
  readHookJsonFootprint
} from './agent-hook-registration-footprint'

const MAX_RETAINED_HOMES = 64
const MAX_OBSERVED_CLAUDE_HOMES = 32

function claudeFootprint(home: string, settings: ClaudeCompatibleHookSettings): AgentHookFootprint {
  const matcher = createManagedCommandMatcher(getManagedScriptFileName(settings))
  const matches = Object.assign(
    (command: string | undefined) =>
      typeof command === 'string' && matcher(unwrapClaudeAsyncPermissionRequest(command)),
    { execForm: matcher.execForm }
  )
  return readHookJsonFootprint(getConfigPath(settings, home), (config) => {
    const statusLine = getStatusLineSlotState(config, getStatusLineScriptFileName(settings))
    return statusLine === 'managed'
      ? 'present'
      : inspectHookEventRegistrations(config.hooks, matches)
  })
}

function createHomeInspector(inspect: (home: string) => AgentHookFootprint) {
  const checked = new Map<string, AgentHookFootprint>()
  return (home: string): AgentHookFootprint => {
    let canonicalHome: string
    try {
      lstatSync(home)
    } catch (error) {
      return isDefinitiveAbsence(error) ? 'absent' : 'unknown'
    }
    try {
      canonicalHome = realpathSync(home)
    } catch {
      return 'unknown'
    }
    const key = normalizeRuntimePathForComparison(home)
    const previous = checked.get(key)
    if (previous !== undefined) {
      return previous
    }
    const footprint = inspect(home)
    checked.set(key, footprint)
    if (footprint === 'present') {
      checked.set(normalizeRuntimePathForComparison(canonicalHome), footprint)
    }
    return footprint
  }
}

export type LocalAgentHookAccountPaths = {
  userHome: string
  dataRoot: string
  claudeHomes: readonly string[]
  codexHomes: readonly string[]
  observedClaudeConfigDirsPath: string
}

function readLocalAgentHookAccountFootprint(paths: LocalAgentHookAccountPaths): AgentHookFootprint {
  const claude = createHomeInspector((home) => claudeFootprint(home, CLAUDE_HOOK_SETTINGS))
  const codex = createHomeInspector(createCodexHookFootprintReader())
  function* inspectHomes(): Iterable<AgentHookFootprint> {
    yield claude(join(paths.userHome, '.claude'))
    yield codex(join(paths.userHome, '.codex'))
    yield claudeFootprint(join(paths.userHome, '.openclaude'), OPENCLAUDE_HOOK_SETTINGS)
    yield codex(join(paths.dataRoot, 'codex-runtime-home', 'home'))
    for (const home of paths.claudeHomes.slice(0, MAX_RETAINED_HOMES)) {
      yield claude(home)
    }
    for (const home of paths.codexHomes.slice(0, MAX_RETAINED_HOMES)) {
      yield codex(home)
    }
    if (
      paths.claudeHomes.length > MAX_RETAINED_HOMES ||
      paths.codexHomes.length > MAX_RETAINED_HOMES
    ) {
      yield 'unknown'
    }
    yield readAgentHookFootprintFile(paths.observedClaudeConfigDirsPath, (text) => {
      const homes: unknown = JSON.parse(text)
      if (!Array.isArray(homes) || homes.length > MAX_OBSERVED_CLAUDE_HOMES) {
        return 'unknown'
      }
      return combineAgentHookFootprints(
        homes.map((home) =>
          typeof home === 'string' && isAbsolute(home) ? claude(home) : 'unknown'
        )
      )
    })
    yield readAgentHookFootprintDirectory(
      join(paths.dataRoot, 'claude-profiles'),
      MAX_RETAINED_HOMES,
      (_id, accountPath) => claude(join(accountPath, 'home'))
    )
    yield readAgentHookFootprintDirectory(
      join(paths.dataRoot, 'codex-accounts'),
      MAX_RETAINED_HOMES,
      (_id, accountPath) => codex(join(accountPath, 'home'))
    )
  }
  return combineAgentHookFootprints(inspectHomes())
}

export function readLocalAgentHookFootprint(paths: LocalAgentHookAccountPaths): AgentHookFootprint {
  function* inspect(): Iterable<AgentHookFootprint> {
    yield readManagedHookScriptFootprint(paths.userHome, paths.dataRoot)
    yield readLocalAgentHookAccountFootprint(paths)
    yield readLocalProviderHookFootprint(paths.userHome)
  }
  return combineAgentHookFootprints(inspect())
}
