import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { codexDestinationAccountKey } from '@/components/status-bar/accounts/codex-restart-status-summary'
import { useAppStore } from '@/store/index'
import { getNotificationWorkspaceLabels } from '@/attention/notification-workspace-labels'
import { isCodexForegroundProcess } from '@/lib/agent-session/accounts/codex/codex-pane-restart-eligibility'
import { collectScopedCodexPanes } from '@/lib/agent-session/accounts/codex/codex-pane-scan'
import { inspectRuntimeTerminalProcess } from '@/runtime/hosted-terminals/inspection/runtime-terminal-process-inspection'
import { resolveWorktreeExecutionHostPlatform } from '@/runtime/hosts/platform/execution-host-facts'
import type { AppState } from '@/store/types'
import type { CodexRestartConsent } from '@/store/terminals/terminal-contracts'
import { isShellProcess } from '#shared/agent-status/process/shell-process-detection'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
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
  platform: NodeJS.Platform | null
): OtherProgram | null {
  if (evidence?.verdict !== 'live' || isCodexForegroundProcess(foregroundProcess)) {
    return null
  }
  if (foregroundProcess && !isShellProcess(foregroundProcess)) {
    return { program: foregroundProcess }
  }
  // macOS starts terminals under `login`, so there a bare prompt looks like a shell's job.
  const { fence } = evidence
  return platform === 'linux' &&
    fence.platform === 'posix' &&
    fence.foregroundPgid !== fence.shellPid
    ? { program: null }
    : null
}

/** The terminals whose notice stays unanswered and names the same account until `stop`. */
function followCodexRestartClick(ptyIds: readonly string[]): {
  valid: ReadonlySet<string>
  stop: () => void
} {
  const destinationOf = (state: AppState, ptyId: string): string | null => {
    const notice = state.codexRestartNoticeByPtyId[ptyId]
    return notice && awaitsCodexRestartAnswer(notice) ? codexDestinationAccountKey(notice) : null
  }
  const clicked = useAppStore.getState()
  const valid = new Set(ptyIds.filter((ptyId) => destinationOf(clicked, ptyId) !== null))
  const stop = useAppStore.subscribe((state, previous) => {
    if (state.codexRestartNoticeByPtyId === previous.codexRestartNoticeByPtyId) {
      return
    }
    for (const ptyId of valid) {
      if (destinationOf(state, ptyId) !== destinationOf(clicked, ptyId)) {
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
  const held: (OtherProgram & { worktreeId: string })[] = []
  const heldPtyIds = new Set<string>()
  await Promise.all(
    collectScopedCodexPanes(state, new Set(ptyIds)).map(async ({ ptyId, tab: { worktreeId } }) => {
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
                otherProgramInFront(read, platform)
              ),
              ANSWER_TIMEOUT_MS,
              null
            )
      if (other) {
        heldPtyIds.add(ptyId)
        held.push({ ...other, worktreeId })
      }
    })
  ).finally(click.stop)
  if (held.length > 0) {
    announceHeldRestarts(held)
  }
  // Kept, replaced, closed, switched or already restarting meanwhile: the click no longer applies.
  const free = ptyIds.filter((ptyId) => !heldPtyIds.has(ptyId) && click.valid.has(ptyId))
  free.forEach((ptyId) => clearedAtByPtyId.set(ptyId, Date.now()))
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
