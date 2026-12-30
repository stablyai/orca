import { paneSessionPartition } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type { TerminalCreateOptions } from './terminal-create-options'
import {
  isAgentLaunchHoldingPane,
  trackRunningAgentLaunchPane
} from '../../../agent-launch/agent-launch-pane-attachment'
import { PaneOwnerContentionError } from '../../../providers/pty/pane-owner-contention-error'
import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { collectLeafIds } from '../../../../shared/workspace-layout/terminal-topology/terminal-pane-layout-tree'
import {
  trackSplitRatios,
  type SplitRollback
} from '../../../persistence/terminal-topology/pane-admission/pending-split-ratios'
import type {
  TerminalPaneAdmission,
  TerminalPaneAdmissionOutcome
} from '../../../persistence/terminal-topology/pane-admission/terminal-pane-admission'
import type { LayoutRefusalCode } from '../../../../shared/workspace-layout/workspace-layout-command-types'
import type { RuntimePtyController } from '../lifecycle/runtime-pty-controller-contract'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { PaneResumeOutcome } from '../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import {
  paneStartFailure,
  type PaneResumeOutcomes,
  type PaneStartStatuses
} from '../surface/pane-start-statuses'
import { TERMINAL_PANE_CLOSED } from '../../../../shared/workspace-layout/closed-pane-spawn-refusal'
import { noteCallerOpenedTerminal } from '../../rpc/server/pairing/paired-terminal-creators'
import { tabListOfPty } from '../../session-tabs/person/person-workspace-target'

type Spawn = NonNullable<RuntimePtyController['spawn']>
type PaneStartStatusSink = Pick<PaneStartStatuses, 'set' | 'clear'>
/** Main-owned/keepOnFailure panes retain failed start status. Each start clears prior resume outcome; only resumesSleepingRecord publishes a new one. */
export type PaneStartArgs = {
  startStatus?: {
    sink: PaneStartStatusSink
    keepOnFailure: boolean
    resumeOutcomes?: Pick<PaneResumeOutcomes, 'set' | 'clear'>
    resumesSleepingRecord?: boolean
    /** What a failed start shows; null shows nothing. */
    failureShown?: (error: unknown) => unknown
  }
}
type AdmittedSpawnArgs = Parameters<Spawn>[0] & {
  splitRollback?: SplitRollback
  worktreeId: string
  tabId: string
  leafId: string
  /** The group a new tab joins; a split stays in its parent's. */
  groupId?: string
  afterTabId?: string
  index?: number
}
/** Spawn inputs looked up only once the pane is written, so main's frame shows it without waiting on them. */
type AfterAdmission = () => Promise<Partial<Parameters<Spawn>[0]>>

/** The pane its placement names: a new tab, or a split beside its parent pane. */
function admissionFor(args: AdmittedSpawnArgs, equalize?: boolean): TerminalPaneAdmission {
  const { tabId, leafId, placement } = args
  const workspace = tabListOfPty(args)
  if (placement?.kind === 'split') {
    const { parentLeafId, direction } = placement
    return {
      type: 'splitPane',
      workspace,
      tabId,
      leafId: parentLeafId,
      direction,
      ...(equalize ? { equalize } : {}),
      ...(args.splitRollback ? { splitRollback: args.splitRollback } : {}),
      newLeafId: leafId
    }
  }
  const row = placement?.kind === 'new-tab' ? placement.row : undefined
  return {
    type: 'createTerminalTab',
    workspace,
    tabId,
    leafId,
    ...(args.groupId ? { groupId: args.groupId } : {}),
    ...(args.afterTabId ? { afterTabId: args.afterTabId } : {}),
    ...(args.index !== undefined ? { index: args.index } : {}),
    ...(row?.customTerminalAgentId
      ? { viewMode: 'terminal' as const }
      : row?.viewMode
        ? { viewMode: row.viewMode }
        : {}),
    ...(row?.customTitle ? { title: row.customTitle } : {}),
    ...(args.cwd ||
    args.launchAgent ||
    args.launchRuntime?.pty.shellOverride ||
    row?.customTerminalAgentId
      ? {
          creation: {
            ...(args.cwd ? { startupCwd: args.cwd } : {}),
            ...(args.launchAgent ? { launchAgent: args.launchAgent } : {}),
            ...(row?.customTerminalAgentId
              ? { customTerminalAgentId: row.customTerminalAgentId }
              : {}),
            ...(args.launchRuntime?.pty.shellOverride
              ? { shellOverride: args.launchRuntime.pty.shellOverride }
              : {})
          }
        }
      : {})
  }
}

function paneStillWritten(
  store: RuntimeStore | null | undefined,
  args: AdmittedSpawnArgs
): boolean {
  const layout = store?.getWorkspaceSession(hostIdOf(args)).terminalLayoutsByTabId?.[args.tabId]
  return collectLeafIds(layout?.root).includes(args.leafId)
}

/** The saved partition the pane's layout is in: the teammates' for their own workspace. */
function hostIdOf(args: AdmittedSpawnArgs): string | undefined {
  return paneSessionPartition(tabListOfPty(args), args.connectionId)
}

/** Takes back a pane the runtime wrote for a start that then failed, so it leaves no tab. */
export async function withdrawRuntimePane(
  store: RuntimeStore | null | undefined,
  args: AdmittedSpawnArgs
): Promise<void> {
  await withdrawAdmittedPane(store, admissionFor(args), hostIdOf(args))
}

/** Withdrawal is not user close and stops no launch; stillStarting preserves already-bound or starting panes. */
export async function withdrawAdmittedPane(
  store: RuntimeStore | null | undefined,
  admission: TerminalPaneAdmission,
  hostId: string | undefined,
  stillStarting?: () => boolean
): Promise<LayoutRefusalCode | 'bound' | 'starting' | null | undefined> {
  const leafId = admission.type === 'createTerminalTab' ? admission.leafId : admission.newLeafId
  const pane = {
    type: 'closePane' as const,
    workspace: admission.workspace,
    tabId: admission.tabId,
    ...(admission.type === 'splitPane' && admission.splitRollback
      ? { splitRollback: admission.splitRollback }
      : {}),
    leafId
  }
  return store?.parts.ptyBindings?.withdrawTerminalPane?.(pane, hostId, stillStarting)
}

/** Writes a pane the runtime asks for into main's copy; what fills it is the caller's. */
export async function admitRuntimePane(
  store: RuntimeStore | null | undefined,
  admission: TerminalPaneAdmission,
  hostId: string | undefined
): Promise<TerminalPaneAdmissionOutcome | undefined> {
  return store?.parts.ptyBindings?.admitTerminalPane?.(admission, hostId)
}

/** Admit before starting; withdraw failed newly admitted panes unless keepOnFailure retains the error surface. */
export async function startInAdmittedPane<T>(
  store: RuntimeStore | null | undefined,
  admission: TerminalPaneAdmission,
  hostId: string | undefined,
  start: (outcome: TerminalPaneAdmissionOutcome | undefined) => Promise<T>,
  keepOnFailure = false
): Promise<{ outcome: TerminalPaneAdmissionOutcome | undefined; result: T }> {
  const outcome = await admitRuntimePane(store, admission, hostId)
  const finish =
    outcome === 'admitted' && store && admission.type === 'splitPane' && admission.splitRollback
      ? trackSplitRatios(store, hostId, admission, admission.splitRollback)
      : undefined
  try {
    return { outcome, result: await start(outcome) }
  } catch (error) {
    if (outcome === 'admitted' && !keepOnFailure && !(error instanceof PaneOwnerContentionError)) {
      await withdrawAdmittedPane(store, admission, hostId)
    }
    throw error
  } finally {
    finish?.()
  }
}

/** A tab main recorded closed; a split whose parent pane left; a create into a held tab naming a pane it lacks. */
function admissionRefusal(code: LayoutRefusalCode, split: boolean): string {
  if (code === 'tab_closed') {
    return 'tab_not_found'
  }
  if (split) {
    return 'terminal_split_source_not_found'
  }
  return code === 'pane_not_found' || code === 'pane_in_other_tab' ? TERMINAL_PANE_CLOSED : code
}

/** Publish pane/tab/group before spawn and mark starting early so views cannot race their own spawn.
 * Withdraw new panes on failure or attachment elsewhere, unless failure retention applies. */
export async function spawnInAdmittedPane(
  store: RuntimeStore | null | undefined,
  controller: Pick<RuntimePtyController, 'spawn'>,
  {
    startStatus,
    equalize,
    afterAdmission,
    ...args
  }: AdmittedSpawnArgs & PaneStartArgs & { afterAdmission?: AfterAdmission; equalize?: boolean }
): ReturnType<Spawn> {
  if (equalize && args.placement?.kind === 'split') {
    args.splitRollback ??= {}
  }
  const {
    groupId: _groupId,
    afterTabId: _afterTabId,
    index: _index,
    splitRollback: _splitRollback,
    ...spawnArgs
  } = args
  const paneKey = `${args.tabId}:${args.leafId}`
  let admittedAs: TerminalPaneAdmissionOutcome | undefined
  startStatus?.sink.set(paneKey, { status: 'starting' })
  startStatus?.resumeOutcomes?.clear(paneKey)
  const resumeOutcomes = startStatus?.resumesSleepingRecord ? startStatus.resumeOutcomes : undefined
  // Bindings start at 1; absent process-local history is generation 0.
  const generationNow = (): number | undefined =>
    store?.getPtyBindingGeneration
      ? (store.getPtyBindingGeneration(
          normalizeExecutionHostId(hostIdOf(args)) ?? LOCAL_EXECUTION_HOST_ID,
          args.leafId
        ) ?? 0)
      : undefined
  const afterGeneration = resumeOutcomes ? generationNow() : undefined
  let reported: { ptyId: string; outcome: PaneResumeOutcome } | undefined
  if (resumeOutcomes) {
    // Capture generation before spawn: terminal id may survive respawn, but the next binding is new.
    spawnArgs.onResumeOutcome = (ptyId, outcome) => {
      reported = { ptyId, outcome }
      resumeOutcomes.set(paneKey, outcome, { ptyId, afterGeneration })
    }
  }
  let run: { outcome: TerminalPaneAdmissionOutcome | undefined; result: Awaited<ReturnType<Spawn>> }
  const start = async (
    admitted: TerminalPaneAdmissionOutcome | undefined
  ): Promise<Awaited<ReturnType<Spawn>>> => {
    if (admitted !== undefined && admitted !== 'admitted' && admitted !== 'exists') {
      throw new Error(admissionRefusal(admitted, args.placement?.kind === 'split'))
    }
    admittedAs = admitted
    const looked = afterAdmission ? await afterAdmission() : undefined
    noteCallerOpenedTerminal(spawnArgs.preAllocatedHandle)
    // SAFETY: Callers require spawn; a lost capability during admission keeps the original failure.
    return controller.spawn!(looked ? { ...spawnArgs, ...looked } : spawnArgs)
  }
  // A paired client can open the temporary pane as soon as admission publishes it.
  const { worktreeId, tabId, leafId } = args
  const resume =
    args.agentSessionEnsure &&
    !args.paneSpawnOperation?.mustExist &&
    args.persistHostSessionBinding !== false &&
    !paneStillWritten(store, args) &&
    !isAgentLaunchHoldingPane(worktreeId, { kind: 'pane', tabId, leafId })
      ? trackRunningAgentLaunchPane({ worktreeId, paneKey })
      : undefined
  const finishResume = (withdraw: boolean): 'withdrawn' | 'proceed' | 'retained' => {
    // A failed removal can roll back. Keep a surviving pane available for Restart.
    if (resume && withdraw && paneStillWritten(store, args)) {
      resume.finish({ kind: 'unconfirmed' })
      return 'retained'
    }
    const kind = withdraw ? 'withdrawn' : 'proceed'
    resume?.finish({ kind })
    return kind
  }
  try {
    // A reconnect into its own pane skips admission: the pane is already written. A spawn bound to
    // no pane has none to write.
    run = args.paneSpawnOperation?.mustExist
      ? { outcome: undefined, result: await start('exists') }
      : args.persistHostSessionBinding === false
        ? { outcome: undefined, result: await start(undefined) }
        : await startInAdmittedPane(
            store,
            admissionFor(args, equalize),
            hostIdOf(args),
            start,
            startStatus?.keepOnFailure
          )
  } catch (error) {
    const disposition = finishResume(
      admittedAs === 'admitted' &&
        !startStatus?.keepOnFailure &&
        !(error instanceof PaneOwnerContentionError)
    )
    if (disposition === 'withdrawn' && args.paneSpawnOperation?.acquisition) {
      args.paneSpawnOperation.acquisition.surfaceWithdrawn = true
    }
    const shown = startStatus?.failureShown ? startStatus.failureShown(error) : error
    // Retained panes show failure; user-closed panes stay gone and contended panes attach to the winner.
    if (
      startStatus &&
      admittedAs &&
      shown !== null &&
      !(error instanceof PaneOwnerContentionError) &&
      (disposition === 'retained' ||
        ((startStatus.keepOnFailure || admittedAs === 'exists') && paneStillWritten(store, args)))
    ) {
      const automatic = spawnArgs.spawnIntent === 'automatic-restore'
      startStatus.sink.set(paneKey, paneStartFailure(shown, automatic))
    } else {
      startStatus?.sink.clear(paneKey)
    }
    // Failed binding resumes nothing here; contention must leave the winner's outcome intact.
    if (!(error instanceof PaneOwnerContentionError)) {
      resumeOutcomes?.clear(paneKey)
    }
    throw error
  }
  const { outcome, result } = run
  const started = result.agentSessionEnsure?.owner.surface ?? result.stablePaneOwner
  const elsewhere = started && (started.tabId !== args.tabId || started.leafId !== args.leafId)
  const withdraw = outcome === 'admitted' && Boolean(elsewhere)
  try {
    if (withdraw) {
      // Clearing "starting" while the temporary pane is visible lets a window start it again.
      await withdrawRuntimePane(store, args)
    }
  } finally {
    if (finishResume(withdraw) === 'retained') {
      startStatus?.sink.set(paneKey, {
        status: 'failed',
        reason: 'The session is open in another pane. You can close this pane.'
      })
    } else {
      startStatus?.sink.clear(paneKey)
    }
  }
  if (elsewhere) {
    resumeOutcomes?.clear(paneKey)
  } else if (reported && afterGeneration !== undefined && generationNow() === afterGeneration) {
    // Same-id SSH reattach may publish no new binding; apply the outcome to the existing binding.
    resumeOutcomes?.set(paneKey, reported.outcome, { ptyId: reported.ptyId })
  }
  return result
}

export type PaneStartArgsOf = (opts: TerminalCreateOptions) => PaneStartArgs
