/**
 * Which distros get the prompt to move their bridge projects (`\\wsl.localhost\…` projects run
 * from Windows) onto the distro's WSL host. Decided from state the window already holds: no WSL
 * call, host connect or poll, so evaluating it can never boot a distro.
 */
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { WslHostStatus } from '../../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import {
  isWslDriveLegacyGitRepo,
  type WslDriveLegacyGitSetting
} from '../../../../shared/remote-runtime/wsl-hosts/wsl-hosts-setting'
import type { WslMoveOrchestratorRecord } from '../../../../shared/wsl-move/wsl-move-orchestrator-types'
import { wslMoveOrchestratorAnswerOf } from '../../../../shared/wsl-move/wsl-move-orchestrator-answer'
import { wslMoveCatalogCandidates, wslMoveDistroOfPath } from './wsl-move-scope-rows'
import { wslMoveOrchestratorDistroKey } from './wsl-move-orchestrator-status'

export type WslBridgeMovePromptInput = {
  /** The WSL hosts switch on, taking new work, with the host server files shipped. */
  enabled: boolean
  /** Main's per-distro records arrived; until then a "Not now" may not be read yet. */
  recordsLoaded: boolean
  records: Readonly<Record<string, WslMoveOrchestratorRecord>>
  repos: readonly Pick<Repo, 'id' | 'path' | 'connectionId' | 'executionHostId'>[]
  folders: readonly Pick<
    FolderWorkspace,
    'id' | 'folderPath' | 'connectionId' | 'executionHostId'
  >[]
  settings: WslDriveLegacyGitSetting | null | undefined
  hostStatuses: readonly Pick<WslHostStatus, 'distro' | 'state'>[]
  /** Keys (see `wslMoveOrchestratorDistroKey`) of distros whose project the user opened this session. */
  openedDistros: ReadonlySet<string>
  /** Keys of distros the registry reports as WSL 1: they can't be hosts, so Move… would only fail. */
  wsl1Distros: ReadonlySet<string>
  /** Keys of every registered distro after a good registry read; null (unknown) filters nothing. */
  registeredDistros: ReadonlySet<string> | null
  now: number
}

export type WslBridgeMovePrompt = { distro: string; projects: number }

/** Whether main stored the prompt's choice; a running move keeps the distro's state instead. */
export function wslBridgeChoiceRecorded(
  action: 'not-now' | 'decline',
  record: WslMoveOrchestratorRecord
): boolean {
  const { state } = record
  return action === 'not-now'
    ? state.kind === 'parked' && state.reason === 'not-now'
    : state.kind === 'parked' && state.cause === 'not-asked'
}

/** Only a distro with no move state, or whose "Not now" lapsed, is asked. */
function recordAllowsPrompt(record: WslMoveOrchestratorRecord | undefined, now: number): boolean {
  // The answer outlives the state (a Restore leaves it pending): honour it first.
  const answer = record ? wslMoveOrchestratorAnswerOf(record) : undefined
  if (answer && (answer.choice === 'not-asked' || now < answer.until)) {
    return false
  }
  const state = record?.state
  if (!state || state.kind === 'idle' || state.kind === 'pending') {
    return true
  }
  // Every other state is a choice, a move under way, or something the host row explains.
  return (
    state.kind === 'parked' &&
    state.reason === 'not-now' &&
    state.until !== undefined &&
    now >= state.until
  )
}

type WslBridgeCatalog = Pick<WslBridgeMovePromptInput, 'repos' | 'folders' | 'settings'>

/** Distros with bridge projects, by `wslMoveOrchestratorDistroKey`, in first-seen spelling. */
export function wslBridgeDistros(catalog: WslBridgeCatalog): Map<string, string> {
  const distros = new Map<string, string>()
  for (const path of [
    ...catalog.repos.map((repo) => repo.path),
    ...catalog.folders.map((folder) => folder.folderPath)
  ]) {
    // Windows-drive projects (`C:\…`, `\\wsl.localhost\<d>\mnt\c\…`) name no movable distro.
    const distro = wslMoveDistroOfPath(path)
    const key = distro ? wslMoveOrchestratorDistroKey(distro) : null
    if (distro && key && !distros.has(key)) {
      distros.set(key, distro)
    }
  }
  return distros
}

/** The distro's bridge projects a move would take. */
export function wslBridgeProjectCount(catalog: WslBridgeCatalog, distro: string): number {
  const candidates = wslMoveCatalogCandidates(catalog, distro)
  return (
    candidates.repoIds.filter((id) => !isWslDriveLegacyGitRepo(catalog.settings, id)).length +
    candidates.folderWorkspaceIds.length
  )
}

/** One prompt per distro that is awake, has bridge projects, and has no move state against it. */
export function wslBridgeMovePrompts(input: WslBridgeMovePromptInput): WslBridgeMovePrompt[] {
  if (!input.enabled || !input.recordsLoaded) {
    return []
  }
  const running = new Set(
    input.hostStatuses
      .filter((status) => status.state === 'ready')
      .map((status) => wslMoveOrchestratorDistroKey(status.distro))
  )
  const prompts: WslBridgeMovePrompt[] = []
  for (const [key, distro] of wslBridgeDistros(input)) {
    // Never boots a distro: only one already running or whose project the user just opened.
    if (!running.has(key) && !input.openedDistros.has(key)) {
      continue
    }
    // WSL 1 can't be a host, and an unregistered distro is gone: Move… would only fail.
    if (
      input.wsl1Distros.has(key) ||
      (input.registeredDistros && !input.registeredDistros.has(key))
    ) {
      continue
    }
    if (!recordAllowsPrompt(input.records[key], input.now)) {
      continue
    }
    const projects = wslBridgeProjectCount(input, distro)
    if (projects > 0) {
      prompts.push({ distro, projects })
    }
  }
  return prompts
}
