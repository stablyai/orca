import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import type { TerminalAgent } from '#shared/agent-status/identity/terminal-agent'
import {
  GENERIC_PROCESS_NAME_AGENTS,
  isAgentForegroundProcess,
  isAgentForegroundWrapperProcess,
  isExpectedAgentProcess,
  recognizeAgentProcess,
  requiresVerifiedForegroundAgent
} from '#shared/agent-status/process/agent-process-recognition'
import { isShellProcess } from '#shared/agent-status/process/shell-process-detection'
import { resolveTerminalTitleAgentType } from '#shared/agent-status/title/terminal-title-agent-type'
import { isWslShellName } from '#shared/shell/launch/local-windows-terminal-runtime'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import type {
  RuntimeTerminalAgentPresenceDependencies,
  RuntimeTerminalAgentPresenceOptions
} from './runtime-terminal-agent-presence-dependencies'

const WRAPPER_RETRY_INTERVAL_MS = 150
const WRAPPER_RETRY_TIMEOUT_MS = 6_500

type OwnerInspection = {
  foregroundProcess: string | null
  verifiedForegroundAgent: TerminalAgent | null
}

type ForegroundVerification = {
  ptyId: string
  pty: RuntimePtyWorktreeRecord | null
  foreground: string | null
  suppressClaude: boolean
  options: RuntimeTerminalAgentPresenceOptions
  requiresVerification: boolean
  getForegroundProcess: (ptyId: string) => Promise<string | null> | null
  confirmForegroundProcess: (ptyId: string) => Promise<string | null> | null
  inspectProcess?: RuntimeTerminalAgentPresenceDependencies['inspectProcess']
}

function titleRequiresVerification(title: string | null): boolean {
  return Boolean(title && requiresVerifiedForegroundAgent(resolveTerminalTitleAgentType(title)))
}

// Why: settled-prompt callers need observed identity from a wrapper even when stale display hints claim another agent.
function explicitWrapperNeedsOwnerInspection(
  options: RuntimeTerminalAgentPresenceOptions
): boolean {
  return (
    options.retryForegroundWrappers === false &&
    options.onObservedAgent !== undefined &&
    isAgentForegroundWrapperProcess(options.foregroundProcess)
  )
}

export function candidatesRequireVerification(
  pty: RuntimePtyWorktreeRecord | null,
  options: RuntimeTerminalAgentPresenceOptions,
  titles: readonly (string | null)[]
): boolean {
  return (
    explicitWrapperNeedsOwnerInspection(options) ||
    requiresVerifiedForegroundAgent(options.verifiedForegroundAgent) ||
    requiresVerifiedForegroundAgent(recognizeAgentProcess(options.foregroundProcess)?.agent) ||
    requiresVerifiedForegroundAgent(pty?.launchAgent) ||
    requiresVerifiedForegroundAgent(pty?.foregroundAgent) ||
    requiresVerifiedForegroundAgent(pty?.launchCommandAgent) ||
    titles.some((title) => titleRequiresVerification(title))
  )
}

export function verifiedForegroundAgentForProcess(
  processName: string | null | undefined,
  verified: TerminalAgent | null | undefined
): TerminalAgent | null {
  if (!isTuiAgent(verified) || !requiresVerifiedForegroundAgent(verified)) {
    return null
  }
  if (!processName || isWslShellName(processName)) {
    return null
  }
  return isAgentForegroundProcess(processName, verified, { verifiedForegroundAgent: verified })
    ? verified
    : null
}

async function readOwnerInspection(
  inspectProcess: ForegroundVerification['inspectProcess'],
  ptyId: string
): Promise<OwnerInspection | null> {
  try {
    const inspection = await inspectProcess?.(ptyId)
    if (!inspection) {
      return null
    }
    return {
      foregroundProcess: inspection.foregroundProcess ?? null,
      verifiedForegroundAgent: inspection.verifiedForegroundAgent ?? null
    }
  } catch {
    return null
  }
}

async function readVerifiedForegroundAgent(
  args: ForegroundVerification,
  verifiedHint: TerminalAgent | null | undefined
): Promise<TerminalAgent | null> {
  if (verifiedHint !== undefined) {
    return verifiedHint
  }
  return (
    (await readOwnerInspection(args.inspectProcess, args.ptyId))?.verifiedForegroundAgent ?? null
  )
}

async function confirmRecognizedForegroundAgent(
  args: ForegroundVerification,
  recognized: { agent: TerminalAgent; processName: string },
  verifiedHint: TerminalAgent | null | undefined
): Promise<boolean> {
  if (args.suppressClaude && isExpectedAgentProcess(recognized.processName, 'claude')) {
    return false
  }
  if (isTuiAgent(recognized.agent) && requiresVerifiedForegroundAgent(recognized.agent)) {
    const verifiedForegroundAgent = await readVerifiedForegroundAgent(args, verifiedHint)
    const matched = isAgentForegroundProcess(recognized.processName, recognized.agent, {
      verifiedForegroundAgent
    })
    if (matched) {
      args.options.onObservedAgent?.(recognized.agent)
    }
    return matched
  }
  if (GENERIC_PROCESS_NAME_AGENTS.has(recognized.agent)) {
    if (
      args.options.foregroundProcess === null &&
      (await readVerifiedForegroundAgent(args, verifiedHint)) !== recognized.agent
    ) {
      return false
    }
    return true
  }
  args.options.onObservedAgent?.(recognized.agent)
  return true
}

async function isRecognizedForegroundAgentProcess(
  args: ForegroundVerification,
  foregroundProcess: string | null,
  retryForegroundWrappers: boolean,
  verifiedHint: TerminalAgent | null | undefined
): Promise<boolean> {
  if (!foregroundProcess || isWslShellName(foregroundProcess)) {
    return false
  }
  const wrapper = isAgentForegroundWrapperProcess(foregroundProcess)
  // Why: macOS p_comm names the native Claude install by its version directory (`2.1.310`).
  const recognized =
    recognizeAgentProcess(foregroundProcess) ??
    (retryForegroundWrappers && !wrapper && !isShellProcess(foregroundProcess)
      ? recognizeAgentProcess(await args.confirmForegroundProcess(args.ptyId))
      : null)
  if (recognized) {
    return confirmRecognizedForegroundAgent(args, recognized, verifiedHint)
  }
  if (wrapper) {
    const verified = verifiedForegroundAgentForProcess(
      foregroundProcess,
      await readVerifiedForegroundAgent(args, verifiedHint)
    )
    if (verified) {
      args.options.onObservedAgent?.(verified)
      return true
    }
  }
  if (!wrapper || !retryForegroundWrappers) {
    return false
  }
  const startedAt = Date.now()
  while (Date.now() - startedAt < WRAPPER_RETRY_TIMEOUT_MS) {
    await new Promise((resolve) => setTimeout(resolve, WRAPPER_RETRY_INTERVAL_MS))
    const refreshed = await args.getForegroundProcess(args.ptyId)
    const refreshedRecognition = recognizeAgentProcess(refreshed)
    if (refreshedRecognition) {
      return confirmRecognizedForegroundAgent(args, refreshedRecognition, undefined)
    }
    if (!refreshed || !isAgentForegroundWrapperProcess(refreshed)) {
      return false
    }
    const verified = verifiedForegroundAgentForProcess(
      refreshed,
      await readVerifiedForegroundAgent(args, undefined)
    )
    if (verified) {
      args.options.onObservedAgent?.(verified)
      return true
    }
  }
  return false
}

export async function verifyForegroundAgentRunning(args: ForegroundVerification): Promise<boolean> {
  const { pty, foreground, options, requiresVerification } = args
  const isWslPane = pty !== null && (pty.isWsl === true || pty.wslDistro != null)
  const hiddenWsl =
    foreground === null
      ? isWslPane
      : isWslShellName(foreground) || (isWslPane && isShellProcess(foreground))
  const shellName =
    foreground !== null && (isShellProcess(foreground) || isWslShellName(foreground))
  const wrapper = foreground !== null && isAgentForegroundWrapperProcess(foreground)
  const recognized = foreground === null ? null : recognizeAgentProcess(foreground)
  const needsOwnerRead =
    options.verifiedForegroundAgent === undefined &&
    ((recognized !== null && requiresVerifiedForegroundAgent(recognized.agent)) ||
      (requiresVerification && wrapper))
  if (foreground === null || hiddenWsl || (requiresVerification && shellName) || needsOwnerRead) {
    const inspection = await readOwnerInspection(args.inspectProcess, args.ptyId)
    if (!inspection) {
      return false
    }
    return await isRecognizedForegroundAgentProcess(
      args,
      inspection.foregroundProcess,
      false,
      inspection.verifiedForegroundAgent
    )
  }
  if (foreground !== null && args.suppressClaude && isExpectedAgentProcess(foreground, 'claude')) {
    return false
  }
  return await isRecognizedForegroundAgentProcess(
    args,
    foreground,
    options.retryForegroundWrappers !== false,
    options.verifiedForegroundAgent
  )
}
