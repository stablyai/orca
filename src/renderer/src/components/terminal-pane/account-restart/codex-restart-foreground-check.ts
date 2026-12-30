import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { codexDestinationAccountKey } from '@/components/status-bar/accounts/codex-restart-status-summary'
import { isForeignMachineCodexPtyId } from '@/lib/agent-session/accounts/codex-pane-selection-lane'
import { useAppStore } from '@/store/index'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { getNotificationWorkspaceLabels } from '@/attention/notification-workspace-labels'
import { announceHeldTerminal } from '@/lib/provider-accounts/restart-typing-hold'
import { isCodexForegroundProcess } from '@/lib/agent-session/accounts/codex/codex-pane-restart-eligibility'
import { collectScopedCodexPanes } from '@/lib/agent-session/accounts/codex/codex-pane-scan'
import {
  inspectRuntimeTerminalProcess,
  isPromptEditorOpenInTerminal
} from '@/runtime/hosted-terminals/inspection/runtime-terminal-process-inspection'
import { resolveWorktreeExecutionHostPlatform } from '@/runtime/hosts/platform/execution-host-facts'
import type { AppState } from '@/store/types'
import type { CodexRestartConsent } from '@/store/terminals/terminal-contracts'
import { getCommandTokenPathBasename } from '#shared/shell/command-resolution/command-token-scanner'
import { isShellProcess } from '#shared/agent-status/process/shell-process-detection'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import type { TerminalTab } from '#shared/workspace-layout/terminal-tab-types'
import type { TerminalProcessInspection } from '#shared/terminal/pty/lifecycle/terminal-process-inspection'
import { awaitsCodexRestartAnswer } from './codex-restart-notice-state'

const ANSWER_TIMEOUT_MS = 5_000
const CLEARANCE_MS = 10_000

/** Null `program`: only a shell leads the job, such as a build script. */
type OtherProgram = { program: string | null }

const clearedAtByPtyId = new Map<string, number>()

/** Another program, only when the host read the foreground group's command lines and none is Codex. */
export function otherProgramInFront(
  { foregroundProcess, foregroundProcessEvidence: evidence }: TerminalProcessInspection,
  platform: NodeJS.Platform | null,
  startedShell?: string | null
): OtherProgram | null {
  if (evidence?.verdict !== 'live' || isCodexForegroundProcess(foregroundProcess)) {
    return null
  }
  const { fence } = evidence
  // The terminal's own shell is in front, whatever it is called.
  if (fence.platform === 'posix' && fence.foregroundPgid === fence.shellPid) {
    return null
  }
  // macOS starts terminals under `login`, so there only the name tells the shell from its job.
  const isShell =
    !foregroundProcess ||
    isShellProcess(foregroundProcess) ||
    (platform !== 'linux' &&
      getCommandTokenPathBasename(startedShell ?? '') === foregroundProcess.replace(/^-/, ''))
  if (!isShell) {
    return { program: foregroundProcess }
  }
  return platform === 'linux' && fence.platform === 'posix' ? { program: null } : null
}

/** The shell Orca started, where this computer owns the terminal; other hosts do not say. */
function startedShellOf(state: AppState, tab: TerminalTab, ptyId: string): string | null {
  return isForeignMachineCodexPtyId(ptyId)
    ? null
    : tab.shellOverride ||
        state.settings?.terminalDefaultShell?.trim() ||
        window.api?.platform?.get?.().shell ||
        null
}

/** The terminals whose notice stays unanswered and names the same account until `stop`. */
function followCodexRestartClick(ptyIds: readonly string[]): {
  valid: ReadonlySet<string>
  stop: () => void
} {
  const destinationOf = (ptyId: string): string | null => {
    const notice = useAppStore.getState().codexRestartNoticeByPtyId[ptyId]
    return notice && awaitsCodexRestartAnswer(notice) ? codexDestinationAccountKey(notice) : null
  }
  const clicked = new Map(ptyIds.map((ptyId) => [ptyId, destinationOf(ptyId)]))
  const valid = new Set(ptyIds.filter((ptyId) => clicked.get(ptyId) !== null))
  const stop = subscribeAppStoreKeys(['codexRestartNoticeByPtyId'], () => {
    for (const ptyId of valid) {
      if (destinationOf(ptyId) !== clicked.get(ptyId)) {
        valid.delete(ptyId)
      }
    }
  })
  return { valid, stop }
}

/** Asks the hosts what is in front, once. Returns the terminals that may restart; the others keep their notice. */
export async function pickRestartableCodexPanes(ptyIds: readonly string[]): Promise<string[]> {
  const state = useAppStore.getState()
  const click = followCodexRestartClick(ptyIds)
  const held = new Map<string, OtherProgram & { worktreeId: string }>()
  const editing = new Map<string, string>()
  await Promise.all(
    collectScopedCodexPanes(state, new Set(ptyIds)).map(async ({ ptyId, tab }) => {
      const { worktreeId } = tab
      const host = resolveWorktreeExecutionHostPlatform(
        state,
        state.runtimeStatusByEnvironmentId,
        worktreeId,
        null
      )
      const platform = host.kind === 'known' ? host.platform : null
      // Windows hosts never say what is in front.
      const other =
        platform === 'win32'
          ? null
          : await withTimeout(
              inspectRuntimeTerminalProcess(ptyId).then((read) =>
                otherProgramInFront(read, platform, startedShellOf(state, tab, ptyId))
              ),
              ANSWER_TIMEOUT_MS,
              null
            )
      if (other) {
        held.set(ptyId, { ...other, worktreeId })
      } else if (await withTimeout(isPromptEditorOpenInTerminal(ptyId), ANSWER_TIMEOUT_MS, false)) {
        editing.set(ptyId, worktreeId)
      }
    })
  ).finally(click.stop)
  // Kept, replaced, closed, switched or already restarting meanwhile: the click no longer applies.
  const applicable = ptyIds.filter((ptyId) => click.valid.has(ptyId))
  const stillHeld = applicable.flatMap((ptyId) => held.get(ptyId) ?? [])
  if (stillHeld.length > 0) {
    announceHeldRestarts(stillHeld)
  }
  for (const ptyId of applicable) {
    const worktreeId = editing.get(ptyId)
    if (worktreeId !== undefined) {
      announceHeldTerminal({ agent: 'codex', worktreeId })
    }
  }
  const free = applicable.filter((ptyId) => !held.has(ptyId) && !editing.has(ptyId))
  const now = Date.now()
  // Expired and missing mean the same; restarts of unopened terminals never read their entry.
  for (const [ptyId, clearedAt] of clearedAtByPtyId) {
    if (now - clearedAt > CLEARANCE_MS) {
      clearedAtByPtyId.delete(ptyId)
    }
  }
  free.forEach((ptyId) => clearedAtByPtyId.set(ptyId, now))
  return free
}

export async function restartCodexPanes(
  ptyIds: readonly string[],
  codexConsentByPtyId?: Record<string, CodexRestartConsent>
): Promise<void> {
  const free = await pickRestartableCodexPanes(ptyIds)
  useAppStore.getState().queuePaneAccountRestarts(free, 'codex', { codexConsentByPtyId })
}

/** A remote terminal can wait hours to be opened. True when its restart left the queue to ask again. */
export function recheckLateCodexRestart(ptyId: string): boolean {
  const clearedAt = clearedAtByPtyId.get(ptyId) ?? 0
  clearedAtByPtyId.delete(ptyId)
  if (Date.now() - clearedAt <= CLEARANCE_MS) {
    return false
  }
  const state = useAppStore.getState()
  const consent = state.codexRestartNoticeByPtyId[ptyId]?.restartConsent
  state.reopenCodexRestartPrompt(ptyId)
  // The user is looking at it now, and the reopened notice took the focus.
  void restartCodexPanes([ptyId], consent && { [ptyId]: { ...consent, focusOnRestart: true } })
  return true
}

function announceHeldRestarts(held: readonly (OtherProgram & { worktreeId: string })[]): void {
  const [{ program, worktreeId }] = held
  const { worktreeLabel: workspace } = getNotificationWorkspaceLabels(
    useAppStore.getState(),
    worktreeId
  )
  const title =
    held.length > 1
      ? translate('terminal.codexRestart.heldTitleMany', "{{count}} terminals weren't restarted", {
          count: held.length
        })
      : translate('accounts.heldForUnsentText.title', "{{agent}} wasn't moved to the new account", {
          agent: 'Codex'
        })
  const description =
    held.length > 1
      ? translate(
          'terminal.codexRestart.heldMany',
          'Other programs or shells are still running in them. Nothing was stopped.'
        )
      : program
        ? translate(
            'terminal.codexRestart.heldProgram',
            '{{program}} is running in its terminal in {{workspace}}. Nothing was stopped.',
            { program, workspace }
          )
        : translate(
            'terminal.codexRestart.heldShell',
            'Another program or shell is still running in its terminal in {{workspace}}. Nothing was stopped.',
            { workspace }
          )
  toast.warning(title, { id: 'codex-restart-held', description })
}
