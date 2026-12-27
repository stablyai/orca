import type { TuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent'
import type { TerminalInputKind } from '../../../../../../shared/terminal/input/terminal-input-kind'
import { TUI_AGENT_CONFIG } from '../../../../../../shared/agent-launch/catalog/tui-agent-config'
import { resolveDraftPasteReadyTimeoutMs } from '../../../../../../shared/agent-launch/startup/readiness/draft-paste-ready-timeout'
import { resolvePasteReadySignal } from '../../../../../../shared/agent-launch/startup/readiness/draft-paste-ready-scanner'
import { sendRuntimePtyInputVerified } from '@/runtime/hosted-terminals/input/runtime-terminal-verified-input'
import { readRuntimePtySubmitInput } from '@/runtime/hosted-terminals/input/runtime-terminal-submit-input'
import { runTerminalPtyInputTransaction } from '@/lib/terminal/input/terminal-pty-input-transaction'
import { waitForAgentReady } from './agent-ready-wait'
import { sendAgentDraftPasteContentNow } from './agent-draft-paste-content'
import { agentDeliversDraftViaNativePrefill } from './agent-native-draft-prefill'
import type { RemotePtyOwner } from '@/runtime/hosted-terminals/streams/runtime-terminal-data-subscription'
import { requiresVerifiedForegroundAgent } from '#shared/agent-status/process/agent-process-recognition'
import { shellReplacedAgentInPty } from './agent-exited-shell-check'
import { evaluateLaunchDraftBeforePaste } from './agent-launch-draft-hook'
import {
  createAgentPtyOwnership,
  isOwnershipHandoffBlocked,
  type AgentPtyOwnership
} from './agent-pty-ownership'
import { remotePtyOwnerMachineForPtyId } from '@/runtime/hosted-terminals/identity/pty-owner-machine-platform'
import {
  resolvePasteIngestHostPlatform,
  waitForAgentPasteEnterDelay
} from './agent-paste-enter-delay'
import {
  waitForAgentDraftInputReadyOnTab,
  waitForAgentOnPty,
  waitForDraftPty,
  withDeadline
} from './agent-paste-draft-wait'

// Bracketed paste keeps prompt insertion atomic; callers separately choose whether to submit with Enter.

// Budget PTY creation and composer readiness separately: slow spawn must neither consume composer grace nor delay failed-launch reporting (STA-3367).
const PTY_SPAWN_TIMEOUT_MS = 8000
// A slower foreground read proves nothing; waiting on it would hold the prompt while the user types in the composer.
const EXITED_AGENT_CHECK_TIMEOUT_MS = 500

/** Paste after DECSET 2004 plus the agent’s composer signal/quiet window. Drafts stay editable unless submit appends Enter; false means no paste. timeoutMs controls readiness only, and onTimeout reports missing readiness. */
export async function pasteDraftWhenAgentReady(args: {
  tabId: string
  content: string
  agent?: TuiAgent
  submit?: boolean
  forcePaste?: boolean
  timeoutMs?: number
  onTimeout?: () => void
  /** A shell replaced the agent before submit; the prompt was not pasted. */
  onAgentExited?: () => void
  onUnconfirmedDelivery?: () => void
  /** The launch pane's PTY once its spawn says the agent started there; null when it didn't. */
  launchPty?: Promise<string | null>
  beforePaste?: () => boolean
}): Promise<boolean> {
  const { tabId, content, agent, submit, forcePaste, timeoutMs, onTimeout, onUnconfirmedDelivery } =
    args

  const agentConfig = agent ? TUI_AGENT_CONFIG[agent] : null

  // Native-prefill agents already received the draft; skip redundant paste unless explicitly forced.
  if (agentDeliversDraftViaNativePrefill(agent, forcePaste)) {
    return false
  }

  const readySignal = resolvePasteReadySignal(agentConfig, submit === true)
  const readinessTimeoutMs = resolveDraftPasteReadyTimeoutMs(agent, timeoutMs)
  const readinessResult = waitForAgentDraftInputReadyOnTab({
    tabId,
    spawnTimeoutMs: PTY_SPAWN_TIMEOUT_MS,
    readinessTimeoutMs,
    readySignal,
    ...(args.launchPty ? { launchPty: args.launchPty } : {})
  })
  // Why: a pane that didn't start is the caller's own outcome to report, not a readiness timeout.
  if (args.launchPty && !(await args.launchPty)) {
    return false
  }
  const readiness = await readinessResult
  if (!readiness || readiness.owner?.isCurrent() === false) {
    onTimeout?.()
    return false
  }

  const { ptyId } = readiness
  const ownership =
    agent && requiresVerifiedForegroundAgent(agent)
      ? createAgentPtyOwnership(ptyId, agent)
      : undefined
  if (!readiness.ready) {
    // Early readiness bytes may precede this observer; process/title ownership allows best-effort fallback, but Codex may still own a startup dialog or discard provisional input.
    const fallbackReady =
      agent && agent !== 'codex'
        ? await waitForAgentReady(tabId, agent, {
            timeoutMs: 1000,
            ...(ownership ? { ownership } : {})
          })
        : { ready: false }
    if (!fallbackReady.ready || readiness.owner?.isCurrent() === false) {
      onTimeout?.()
      return false
    }
    // Process existence does not prove composer readiness; report blind writes separately (#22479).
    onUnconfirmedDelivery?.()
  } else if (
    submit === true &&
    (await withDeadline(shellReplacedAgentInPty(ptyId), EXITED_AGENT_CHECK_TIMEOUT_MS))
  ) {
    // Composer bytes can outlive the CLI; Enter must not reach the shell that replaced it.
    args.onAgentExited?.()
    return false
  }

  return await sendBracketedPasteToAgent({
    ptyId,
    owner: readiness.owner,
    content,
    submit: submit === true,
    agent,
    inputKind: 'launch',
    ...(ownership ? { ownership } : {}),
    beforePaste: args.beforePaste
  })
}

export async function pasteDraftToAgentPtyWhenReady(args: {
  ptyId: string
  content: string
  agent?: TuiAgent
  submit?: boolean
  forcePaste?: boolean
  timeoutMs?: number
  onTimeout?: () => void
  onUnconfirmedDelivery?: () => void
  /** Last check after readiness; false drops the paste. */
  beforePaste?: () => Promise<boolean>
  ownership?: AgentPtyOwnership
}): Promise<boolean> {
  const { ptyId, content, agent, submit, forcePaste, timeoutMs, onTimeout, onUnconfirmedDelivery } =
    args
  const agentConfig = agent ? TUI_AGENT_CONFIG[agent] : null

  if (agentDeliversDraftViaNativePrefill(agent, forcePaste)) {
    return false
  }

  const ownership =
    agent && requiresVerifiedForegroundAgent(agent)
      ? (args.ownership ?? createAgentPtyOwnership(ptyId, agent))
      : undefined
  if (ownership && (ownership.ptyId !== ptyId || ownership.agent !== agent)) {
    return false
  }

  const readySignal = resolvePasteReadySignal(agentConfig, submit === true)
  const budget = resolveDraftPasteReadyTimeoutMs(agent, timeoutMs)
  const readiness = await waitForDraftPty(ptyId, budget, readySignal)
  if (!readiness || readiness.owner?.isCurrent() === false) {
    onTimeout?.()
    return false
  }
  if (!readiness.ready) {
    const fallbackReady =
      agent && agent !== 'codex' ? await waitForAgentOnPty(ptyId, agent, 1000, ownership) : false
    if (!fallbackReady || readiness.owner?.isCurrent() === false) {
      onTimeout?.()
      return false
    }
    onUnconfirmedDelivery?.()
  }
  return await sendBracketedPasteToAgent({
    ptyId,
    owner: readiness.owner,
    content,
    submit: submit === true,
    agent,
    inputKind: 'launch',
    ...(ownership ? { ownership } : {}),
    beforePaste: args.beforePaste
  })
}

async function sendBracketedPasteToAgent(args: {
  ptyId: string
  owner?: RemotePtyOwner
  content: string
  submit: boolean
  agent?: TuiAgent
  inputKind: TerminalInputKind
  beforePaste?: () => boolean | Promise<boolean>
  ownership?: AgentPtyOwnership
}): Promise<boolean> {
  const { ptyId, agent, inputKind, owner, beforePaste } = args
  const write = (data: string) => sendRuntimePtyInputVerified(ptyId, data, inputKind, { owner })
  const submitRetryDelayMs = agent ? TUI_AGENT_CONFIG[agent]?.submitRetryDelayMs : undefined
  const ownership =
    agent && requiresVerifiedForegroundAgent(agent)
      ? (args.ownership ?? createAgentPtyOwnership(ptyId, agent))
      : undefined
  if (ownership && (ownership.ptyId !== ptyId || ownership.agent !== agent)) {
    return false
  }
  const agentOwnsPty = async (): Promise<boolean> => {
    if (!ownership) {
      return true
    }
    if (owner?.isCurrent() === false || isOwnershipHandoffBlocked(ptyId)) {
      return false
    }
    return (await ownership.holds(ptyId)) && !isOwnershipHandoffBlocked(ptyId)
  }
  const requestedVerifiedSubmit = args.submit && ownership !== undefined
  try {
    // Keep paste, Enter and retry under one PTY lock or another paste could submit a half-written prompt.
    return await runTerminalPtyInputTransaction(ptyId, async () => {
      if (owner?.isCurrent() === false || (await beforePaste?.()) === false) {
        return false
      }
      const evaluated = await evaluateLaunchDraftBeforePaste({
        ptyId,
        content: args.content,
        inputKind,
        submit: args.submit,
        beforePaste,
        ...(ownership ? { ownership } : {})
      })
      if (!evaluated.allowed) {
        return false
      }
      const hookConfirmSubmit = evaluated.confirmSubmit
      const confirmSubmit = hookConfirmSubmit
        ? async (): Promise<boolean> =>
            (await hookConfirmSubmit()) && (await beforePaste?.()) !== false
        : undefined
      const writeGuard = async (): Promise<boolean> =>
        owner?.isCurrent() !== false && (await agentOwnsPty())
      const pastedBytes = await sendAgentDraftPasteContentNow(
        ptyId,
        evaluated.text,
        inputKind,
        owner ? write : undefined,
        undefined,
        // Why: Step's generic process name also belongs to Smallstep; prove ownership inside the lock right before writing.
        writeGuard,
        ownership ? writeGuard : undefined
      )
      const pasted = pastedBytes !== null
      if (!pasted || !evaluated.submit) {
        return pasted
      }

      const pendingSubmitInput = readRuntimePtySubmitInput(ptyId, owner)
      await waitForAgentPasteEnterDelay(
        resolvePasteIngestHostPlatform(remotePtyOwnerMachineForPtyId(ptyId)),
        pastedBytes
      )
      // Before the check below: an agent that exits during this wait must not leave Enter to its shell.
      const submitInput = await pendingSubmitInput
      if (confirmSubmit && !(await confirmSubmit())) {
        return requestedVerifiedSubmit ? false : pasted
      }
      // Enter lands after the paste delay, so Step ownership must be fresh again before submitting.
      if (!(await agentOwnsPty()) || (ownership && isOwnershipHandoffBlocked(ptyId))) {
        return requestedVerifiedSubmit ? false : pasted
      }
      const submitted = await write(submitInput)

      if (submitRetryDelayMs !== undefined) {
        // Some composers render before accepting Enter; retry best-effort without downgrading the first submission verdict.
        await new Promise<void>((resolve) => window.setTimeout(resolve, submitRetryDelayMs))
        if (confirmSubmit && !(await confirmSubmit())) {
          return submitted
        }
        if (!(await agentOwnsPty()) || (ownership && isOwnershipHandoffBlocked(ptyId))) {
          return submitted
        }
        try {
          await write(submitInput)
        } catch {
          // Why: a rejected retry leaves the first Enter's verdict untouched.
        }
      }

      return submitted
    })
  } catch {
    return false
  }
}
