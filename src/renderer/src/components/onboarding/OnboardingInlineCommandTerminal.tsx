// COMPAT(wsl-bridge): removed when WSL runs as an orcad host.
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { Loader2 } from 'lucide-react'
import TerminalPane from '@/components/terminal-pane/TerminalPane'
import { primeTerminalWebglAddon } from '@/lib/pane-manager/terminal-rendering/terminal-webgl-addon-loader'
import { PASTE_TERMINAL_TEXT_EVENT, type PasteTerminalTextDetail } from '@/constants/terminal'
import { focusTerminalTabSurface } from '@/lib/pane-manager/pane-focus/focus-terminal-tab-surface'
import {
  ORCA_TERMINAL_COMMAND_FINISHED_EVENT,
  type TerminalCommandFinishedEventDetail
} from '@/lib/terminal/output/terminal-command-finished-event'
import { useTranslate } from '@/i18n/use-translate'
import { brandEphemeralSetupTerminalWorktreeId } from '#shared/workspace-setup/ephemeral-setup-terminal-worktree-id'
import { appStoreActions } from '@/store/actions'

const ONBOARDING_INLINE_TERMINAL_WORKTREE_ID = 'onboarding-inline-terminal'
const AUTO_INSERT_DELAY_MS = 250
const READY_RETRY_MS = 100
// PTY startup may fail before exposing an ID; bound readiness polling to avoid hidden perpetual timers.
export const READY_MAX_ATTEMPTS = 50
const PTY_TEXT_FALLBACK_MS = 750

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
  /** The computer the command must run on, null for this one; without it, the focused runtime. */
  hostEnvironmentId?: string | null
  /** Runs the command as the terminal opens, with this environment, instead of only typing it in. */
  runAtOnce?: { env?: Record<string, string> }
  onOpened?: () => void
  onInteracted?: (method: 'keyboard' | 'pointer', event?: KeyboardEvent<HTMLElement>) => void
  onTerminalExit?: () => void
  // OSC 133;D reports the command outcome while the shell remains alive.
  onCommandFinished?: (bestEffortExitCode: number | null) => void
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
  hostEnvironmentId,
  runAtOnce,
  onOpened,
  onInteracted,
  onTerminalExit,
  onCommandFinished
}: OnboardingInlineCommandTerminalProps): React.JSX.Element {
  const t = useTranslate()
  // Brand synthetic IDs so remote runtimes recognize the floating terminal scope.
  const worktreeId = useMemo(
    () => brandEphemeralSetupTerminalWorktreeId(worktreeIdProp, hostEnvironmentId),
    [worktreeIdProp, hostEnvironmentId]
  )
  const createTab = appStoreActions.createTab
  const closeTab = appStoreActions.closeTab
  const setActiveTabForWorktree = appStoreActions.setActiveTabForWorktree
  const setTabCustomTitle = appStoreActions.setTabCustomTitle
  const prefersReducedMotion = useMemo(
    () =>
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    []
  )
  const [cwd, setCwd] = useState<string | null>(null)
  const [createdTab, setCreatedTab] = useState<{
    id: string
    shellOverride: string | undefined
  } | null>(null)
  const tabId = createdTab?.id ?? null
  // Reduced-motion users start entered; others need a collapsed first paint for interpolation.
  const [entered, setEntered] = useState(prefersReducedMotion)
  const terminalSectionRef = useRef<HTMLElement>(null)
  // The first tab takes the command with it; a later change of it is a new terminal's business.
  const startup = useRef(runAtOnce && { command, ...runAtOnce })
  const autoInsertedRef = useRef<{ tabId: string; command: string } | null>(null)

  useEffect(() => {
    onOpened?.()
  }, [onOpened])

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

  useEffect(() => {
    const tab = createTab(worktreeId, undefined, shellOverride, {
      activate: false,
      recordInteraction: false,
      forceHostRuntime,
      ...(startup.current && { pendingStartup: startup.current })
    })
    setActiveTabForWorktree(worktreeId, tab.id)
    setTabCustomTitle(tab.id, title, { recordInteraction: false })
    setCreatedTab({ id: tab.id, shellOverride: tab.shellOverride })
    if (startup.current) {
      // It brought its command along, so nothing is left to type in.
      autoInsertedRef.current = { tabId: tab.id, command: startup.current.command }
    }
    return () => {
      // Close the backing tab when setup disappears so installer shells cannot keep running invisibly.
      closeTab(tab.id, { recordInteraction: false, reason: 'cleanup' })
    }
  }, [
    closeTab,
    createTab,
    forceHostRuntime,
    setActiveTabForWorktree,
    setTabCustomTitle,
    shellOverride,
    title,
    worktreeId
  ])

  useEffect(() => {
    if (!autoScrollIntoView) {
      return undefined
    }
    if (prefersReducedMotion) {
      const scrollFrame = window.requestAnimationFrame(() => {
        terminalSectionRef.current?.scrollIntoView({ behavior: 'auto', block: 'center' })
      })
      return () => window.cancelAnimationFrame(scrollFrame)
    }
    // Double rAF commits collapsed styles before entering so height/opacity transitions can interpolate.
    let enteredFrame: number | null = null
    const enterFrame = window.requestAnimationFrame(() => {
      enteredFrame = window.requestAnimationFrame(() => setEntered(true))
    })
    return () => {
      window.cancelAnimationFrame(enterFrame)
      if (enteredFrame !== null) {
        window.cancelAnimationFrame(enteredFrame)
      }
    }
  }, [autoScrollIntoView, prefersReducedMotion])

  useEffect(() => {
    if (autoScrollIntoView) {
      return undefined
    }
    let enteredFrame: number | null = null
    const enterFrame = window.requestAnimationFrame(() => {
      enteredFrame = window.requestAnimationFrame(() => setEntered(true))
    })
    return () => {
      window.cancelAnimationFrame(enterFrame)
      if (enteredFrame !== null) {
        window.cancelAnimationFrame(enteredFrame)
      }
    }
  }, [autoScrollIntoView])

  // Wait for height to settle before one smooth scroll; per-frame geometry tracking would visibly step.
  useEffect(() => {
    if (!autoScrollIntoView || !entered || prefersReducedMotion) {
      return
    }
    const section = terminalSectionRef.current
    if (!section) {
      return
    }
    const scrollTimer = window.setTimeout(() => {
      section.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }, 500)
    return () => window.clearTimeout(scrollTimer)
  }, [autoScrollIntoView, entered, prefersReducedMotion])

  const insertCommand = useCallback(() => {
    if (!createdTab) {
      return
    }
    const terminalCommand = prepareCommandForShell?.(command, createdTab.shellOverride) ?? command
    if (
      autoInsertedRef.current?.tabId === createdTab.id &&
      autoInsertedRef.current.command === terminalCommand
    ) {
      return
    }
    autoInsertedRef.current = { tabId: createdTab.id, command: terminalCommand }
    if (autoScrollIntoView) {
      terminalSectionRef.current?.scrollIntoView({
        behavior: 'auto',
        block: 'nearest'
      })
    }
    window.dispatchEvent(
      new CustomEvent<PasteTerminalTextDetail>(PASTE_TERMINAL_TEXT_EVENT, {
        detail: {
          tabId: createdTab.id,
          text: terminalCommand.trim()
        }
      })
    )
    focusTerminalTabSurface(createdTab.id)
  }, [autoScrollIntoView, command, createdTab, prepareCommandForShell])

  useEffect(() => {
    if (!tabId || !cwd) {
      return
    }
    let canceled = false
    let insertionTimer: number | null = null
    let retryTimer: number | null = null
    let ptyFirstSeenAt: number | null = null

    const scheduleInsert = (): void => {
      if (insertionTimer !== null) {
        return
      }
      insertionTimer = window.setTimeout(() => {
        if (!canceled) {
          insertCommand()
        }
      }, AUTO_INSERT_DELAY_MS)
    }

    const waitForTerminal = (attempt: number): void => {
      if (canceled) {
        return
      }
      const terminal =
        terminalSectionRef.current?.querySelector<HTMLElement>('[data-terminal-tab-id]')
      if (terminal?.dataset.terminalTabId === tabId && terminal.querySelector('[data-pty-id]')) {
        // Wait for prompt text to avoid double-echoing pasted drafts before the login shell is ready.
        if (terminal.querySelector('.xterm-rows')?.textContent?.trim()) {
          scheduleInsert()
          return
        }
        if (ptyFirstSeenAt == null) {
          ptyFirstSeenAt = Date.now()
        }
        // GPU/canvas renderers may expose no DOM prompt text; settled PTY presence provides a bounded fallback.
        if (Date.now() - ptyFirstSeenAt >= PTY_TEXT_FALLBACK_MS) {
          scheduleInsert()
          return
        }
      } else {
        ptyFirstSeenAt = null
      }
      const nextAttempt = getNextTerminalReadyRetryAttempt(attempt)
      if (nextAttempt !== null) {
        retryTimer = window.setTimeout(() => waitForTerminal(nextAttempt), READY_RETRY_MS)
      }
    }

    waitForTerminal(0)
    return () => {
      canceled = true
      if (retryTimer !== null) {
        window.clearTimeout(retryTimer)
      }
      if (insertionTimer !== null) {
        window.clearTimeout(insertionTimer)
      }
    }
  }, [cwd, insertCommand, tabId])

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

export function getNextTerminalReadyRetryAttempt(attempt: number): number | null {
  return attempt < READY_MAX_ATTEMPTS ? attempt + 1 : null
}
