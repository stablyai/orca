// COMPAT(wsl-bridge): removed when WSL runs as an orcad host.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { Loader2 } from 'lucide-react'
import TerminalPane from '@/components/terminal-pane/TerminalPane'
import { primeTerminalWebglAddon } from '@/lib/pane-manager/terminal-rendering/terminal-webgl-addon-loader'
import {
  ORCA_TERMINAL_COMMAND_FINISHED_EVENT,
  type TerminalCommandFinishedEventDetail
} from '@/lib/terminal/output/terminal-command-finished-event'
import { useTranslate } from '@/i18n/use-translate'
import { brandEphemeralSetupTerminalWorktreeId } from '#shared/workspace-setup/ephemeral-setup-terminal-worktree-id'
import { appStoreActions } from '@/store/actions'
import { useEphemeralSetupTab } from './use-ephemeral-setup-tab'
import { useInlineTerminalEntrance } from './use-inline-terminal-entrance'
import { useInsertCommandWhenReady } from './use-insert-command-when-ready'

const ONBOARDING_INLINE_TERMINAL_WORKTREE_ID = 'onboarding-inline-terminal'

type OnboardingInlineCommandTerminalProps = {
  command: string
  prepareCommandForShell?: (command: string, shellOverride: string | undefined) => string
  title: string
  description?: string
  ariaLabel: string
  terminalHeightPx?: number
  terminalTopMarginPx?: number
  descriptionPaddingClassName?: string
  autoScrollIntoView?: boolean
  worktreeId?: string
  shellOverride?: string
  forceHostRuntime?: boolean
  onOpened?: () => void
  onInteracted?: (method: 'keyboard' | 'pointer', event?: KeyboardEvent<HTMLElement>) => void
  onTerminalExit?: () => void
  // OSC 133;D reports the command outcome while the shell remains alive.
  onCommandFinished?: (bestEffortExitCode: number | null) => void
}

function useCommandFinished(
  worktreeId: string,
  onCommandFinished: ((bestEffortExitCode: number | null) => void) | undefined
): void {
  useEffect(() => {
    if (!onCommandFinished) {
      return
    }
    const handleCommandFinished = (event: Event): void => {
      const detail = (event as CustomEvent<TerminalCommandFinishedEventDetail>).detail
      if (detail?.worktreeId !== worktreeId) {
        return
      }
      onCommandFinished(detail.exitCode)
    }
    window.addEventListener(ORCA_TERMINAL_COMMAND_FINISHED_EVENT, handleCommandFinished)
    return () => {
      window.removeEventListener(ORCA_TERMINAL_COMMAND_FINISHED_EVENT, handleCommandFinished)
    }
  }, [onCommandFinished, worktreeId])
}

function useHomeDirectory(): string | null {
  const [cwd, setCwd] = useState<string | null>(null)
  useEffect(() => {
    let cancelled = false
    // Overlap the WebGL addon load with the cwd IPC so the pane attaches WebGL on first paint.
    void primeTerminalWebglAddon()
    void window.api.app.getFloatingTerminalCwd({ path: '~' }).then((nextCwd) => {
      if (!cancelled) {
        setCwd(nextCwd)
      }
    })
    return () => {
      cancelled = true
    }
  }, [])
  return cwd
}

/** Run one setup command in an ephemeral floating-scoped terminal, inserting once its PTY is ready. */
export function OnboardingInlineCommandTerminal({
  command,
  prepareCommandForShell,
  title,
  description,
  ariaLabel,
  terminalHeightPx = 280,
  terminalTopMarginPx = 20,
  descriptionPaddingClassName = 'px-4 py-3',
  autoScrollIntoView = true,
  worktreeId: worktreeIdProp = ONBOARDING_INLINE_TERMINAL_WORKTREE_ID,
  shellOverride,
  forceHostRuntime = false,
  onOpened,
  onInteracted,
  onTerminalExit,
  onCommandFinished
}: OnboardingInlineCommandTerminalProps): React.JSX.Element {
  const t = useTranslate()
  // Brand synthetic IDs so remote runtimes recognize the floating terminal scope.
  const worktreeId = useMemo(
    () => brandEphemeralSetupTerminalWorktreeId(worktreeIdProp),
    [worktreeIdProp]
  )
  const closeTab = appStoreActions.closeTab
  const terminalSectionRef = useRef<HTMLElement>(null)

  useEffect(() => {
    onOpened?.()
  }, [onOpened])

  useCommandFinished(worktreeId, onCommandFinished)
  const cwd = useHomeDirectory()
  const createdTab = useEphemeralSetupTab({ worktreeId, title, shellOverride, forceHostRuntime })
  const entered = useInlineTerminalEntrance(terminalSectionRef, autoScrollIntoView)
  useInsertCommandWhenReady({
    command,
    prepareCommandForShell,
    createdTab,
    cwd,
    terminalSectionRef,
    autoScrollIntoView
  })
  const tabId = createdTab?.id ?? null

  // Animate grid 0fr→1fr to natural height without max-height gaps, preserving xterm’s measurable mount container.
  return (
    <div
      aria-hidden={!entered}
      className="grid transition-[grid-template-rows,opacity,margin-top] duration-[700ms] ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none"
      style={{
        gridTemplateRows: entered ? '1fr' : '0fr',
        opacity: entered ? 1 : 0,
        marginTop: entered ? terminalTopMarginPx : 0
      }}
    >
      <section
        ref={terminalSectionRef}
        aria-label={ariaLabel}
        className="min-h-0 overflow-hidden rounded-xl border border-border bg-card"
      >
        {description ? (
          <div className={`border-b border-border ${descriptionPaddingClassName}`}>
            <p className="text-xs leading-relaxed text-muted-foreground">{description}</p>
          </div>
        ) : null}
        <div
          className="relative min-h-0 bg-background"
          style={{ height: terminalHeightPx }}
          onKeyDownCapture={(event) => onInteracted?.('keyboard', event)}
          onPointerDownCapture={() => onInteracted?.('pointer')}
        >
          {cwd && tabId ? (
            <TerminalPane
              tabId={tabId}
              worktreeId={worktreeId}
              cwd={cwd}
              isActive
              isVisible
              showSplitButton={false}
              onPtyExit={() => {
                onTerminalExit?.()
                closeTab(tabId, { recordInteraction: false, reason: 'pty-exit' })
              }}
              onCloseTab={() => closeTab(tabId, { recordInteraction: false, reason: 'cleanup' })}
            />
          ) : (
            <div className="flex h-full items-center justify-center gap-2 text-xs text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
              {t(
                'auto.components.onboarding.OnboardingInlineCommandTerminal.4123609efd',
                'Starting terminal...'
              )}
            </div>
          )}
        </div>
      </section>
    </div>
  )
}
