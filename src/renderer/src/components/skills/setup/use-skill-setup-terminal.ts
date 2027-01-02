// COMPAT(wsl-bridge): removed when WSL runs as an orcad host.
import { useCallback, useRef, useState } from 'react'
import { useMountedRef } from '@/hooks/useMountedRef'
import { createTerminalSnapshot, type SkillTerminalSnapshot } from './skill-terminal-snapshot'
import { recheckSurfacesAfterAgentSkillInstall } from './agent-skill-recheck-surface-sync'
import type { WslAgentSkillSetupPanelProps } from './wsl-agent-skill-setup-panel-props'

type SkillSetupTerminalOptions = {
  command: string
  shellOverride: WslAgentSkillSetupPanelProps['terminalShellOverride']
  runtime: WslAgentSkillSetupPanelProps['terminalRuntime']
  onBeforeOpen: WslAgentSkillSetupPanelProps['onBeforeOpenTerminal']
  onRecheck: WslAgentSkillSetupPanelProps['onRecheck']
  freshnessSkillName: WslAgentSkillSetupPanelProps['freshnessSkillName']
}

type SkillSetupTerminal = {
  terminalOpen: boolean
  /** Preparing, before the terminal shows. */
  terminalOpening: boolean
  terminalSnapshot: SkillTerminalSnapshot | null
  /** Counts the runs, so that a retry gets a new terminal. */
  terminalAttempt: number
  setupRunning: boolean
  failedExitCode: number | null
  openSetupTerminal: () => void
  handleCommandFinished: (bestEffortExitCode: number | null) => void
  handleTerminalExit: () => void
}

async function succeeds(run: SkillSetupTerminalOptions['onBeforeOpen']): Promise<boolean> {
  try {
    await run?.()
    return true
  } catch {
    return false
  }
}

/** Runs a skill setup command in an inline terminal and rechecks the skill once when the run ends. */
export function useSkillSetupTerminal({
  command,
  shellOverride,
  runtime,
  onBeforeOpen,
  onRecheck,
  freshnessSkillName
}: SkillSetupTerminalOptions): SkillSetupTerminal {
  const [terminalOpen, setTerminalOpen] = useState(false)
  const [terminalSnapshot, setTerminalSnapshot] = useState<SkillTerminalSnapshot | null>(null)
  const [terminalAttempt, setTerminalAttempt] = useState(0)
  const [terminalOpening, setTerminalOpening] = useState(false)
  const [setupRunning, setSetupRunning] = useState(false)
  const [failedExitCode, setFailedExitCode] = useState<number | null>(null)
  const setupRunningRef = useRef(false)
  const mountedRef = useMountedRef()

  const openSetupTerminal = (): void => {
    if (terminalOpening || setupRunning) {
      return
    }
    const nextSnapshot = createTerminalSnapshot(command, shellOverride, runtime)
    setTerminalOpening(true)
    if (failedExitCode !== null) {
      setTerminalOpen(false)
    }
    void (async () => {
      const prepared = await succeeds(onBeforeOpen)
      if (!mountedRef.current) {
        return
      }
      setTerminalOpening(false)
      if (prepared) {
        setTerminalSnapshot(nextSnapshot)
        setTerminalAttempt((attempt) => attempt + 1)
        setTerminalOpen(true)
        setupRunningRef.current = true
        setSetupRunning(true)
      }
    })()
  }

  // Why: PTY exit is the shell's status; OSC 133;D reports the install command.
  const handleCommandFinished = useCallback(
    (bestEffortExitCode: number | null): void => {
      // Nested shells can emit duplicate completion markers in one PTY chunk.
      if (!setupRunningRef.current) {
        return
      }
      setupRunningRef.current = false
      setSetupRunning(false)
      if (bestEffortExitCode !== null) {
        setFailedExitCode(bestEffortExitCode === 0 ? null : bestEffortExitCode)
      }
      recheckSurfacesAfterAgentSkillInstall(onRecheck, freshnessSkillName)
    },
    [freshnessSkillName, onRecheck]
  )

  const handleTerminalExit = useCallback((): void => {
    const shouldRecheck = setupRunningRef.current
    if (mountedRef.current) {
      setupRunningRef.current = false
      setTerminalOpen(false)
      setSetupRunning(false)
    }
    void (shouldRecheck && recheckSurfacesAfterAgentSkillInstall(onRecheck, freshnessSkillName))
  }, [freshnessSkillName, mountedRef, onRecheck])

  return {
    terminalOpen,
    terminalOpening,
    terminalSnapshot,
    terminalAttempt,
    setupRunning,
    failedExitCode,
    openSetupTerminal,
    handleCommandFinished,
    handleTerminalExit
  }
}
