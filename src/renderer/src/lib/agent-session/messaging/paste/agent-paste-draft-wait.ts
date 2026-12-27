import type { TuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent'
import {
  isAgentForegroundProcess,
  requiresVerifiedForegroundAgent
} from '../../../../../../shared/agent-status/process/agent-process-recognition'
import { useAppStore } from '@/store/index'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { inspectRuntimeTerminalProcess } from '@/runtime/hosted-terminals/inspection/runtime-terminal-process-inspection'
import {
  captureRemotePtyOwner,
  type RemotePtyOwner
} from '@/runtime/hosted-terminals/streams/runtime-terminal-data-subscription'
import { waitForAgentDraftInputReady } from './agent-draft-readiness'
import { createAgentPtyOwnership, type AgentPtyOwnership } from './agent-pty-ownership'

const SEAM_PTY_IDS_FIELDS = ['ptyIdsByTabId'] as const

type DraftPty = { ptyId: string; ready: boolean; owner: RemotePtyOwner | undefined } | null

export async function waitForDraftPty(
  ptyId: string,
  timeoutMs: number,
  readySignal: Parameters<typeof waitForAgentDraftInputReady>[2]
): Promise<DraftPty> {
  const owner = captureRemotePtyOwner(ptyId)
  const ready = await waitForAgentDraftInputReady(ptyId, timeoutMs, readySignal, owner)
  return ready === null ? null : { ptyId, ready, owner }
}

export function waitForAgentDraftInputReadyOnTab(args: {
  tabId: string
  spawnTimeoutMs: number
  readinessTimeoutMs: number
  readySignal: Parameters<typeof waitForAgentDraftInputReady>[2]
  launchPty?: Promise<string | null>
}): Promise<DraftPty> {
  return new Promise((resolve) => {
    const readinessByPtyId = new Map<string, Promise<DraftPty>>()
    let settled = false
    let spawnTimer: number | null = null
    let unsubscribeStore: (() => void) | null = null
    const finish = (result: DraftPty): void => {
      if (settled) {
        return
      }
      settled = true
      if (spawnTimer !== null) {
        window.clearTimeout(spawnTimer)
      }
      unsubscribeStore?.()
      resolve(result)
    }
    const watchPty = (ptyId: string): Promise<DraftPty> => {
      const existing = readinessByPtyId.get(ptyId)
      if (existing) {
        return existing
      }
      const readiness = waitForDraftPty(ptyId, args.readinessTimeoutMs, args.readySignal)
      readinessByPtyId.set(ptyId, readiness)
      return readiness
    }
    const deliverPty = (ptyId: string): void => {
      if (settled) {
        return
      }
      if (spawnTimer !== null) {
        window.clearTimeout(spawnTimer)
      }
      unsubscribeStore?.()
      void watchPty(ptyId).then(finish)
    }
    const bindFromState = (state: ReturnType<typeof useAppStore.getState>): void => {
      const ptyIds = state.ptyIdsByTabId[args.tabId] ?? []
      if (args.launchPty) {
        // Each pane's readiness attaches before its primary handler drains startup bytes.
        for (const ptyId of ptyIds) {
          void watchPty(ptyId)
        }
      } else if (ptyIds[0]) {
        deliverPty(ptyIds[0])
      }
    }
    if (args.launchPty) {
      void args.launchPty.then((ptyId) => (ptyId ? deliverPty(ptyId) : finish(null)))
    } else {
      spawnTimer = window.setTimeout(() => finish(null), args.spawnTimeoutMs)
    }
    unsubscribeStore = subscribeAppStoreKeys(SEAM_PTY_IDS_FIELDS, () =>
      bindFromState(useAppStore.getState())
    )
    bindFromState(useAppStore.getState())
  })
}

export async function waitForAgentOnPty(
  ptyId: string,
  agent: TuiAgent,
  timeoutMs: number,
  ownership?: AgentPtyOwnership
): Promise<boolean> {
  const requiresVerification = requiresVerifiedForegroundAgent(agent)
  let verifier = requiresVerification ? (ownership ?? null) : null
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const process = await withDeadline(
        inspectRuntimeTerminalProcess(ptyId),
        Math.max(0, deadline - Date.now())
      )
      if (!process) {
        return false
      }
      if (requiresVerification) {
        verifier ??= createAgentPtyOwnership(ptyId, agent)
        if (verifier.agent === agent && verifier.accepts(ptyId, process)) {
          return true
        }
      } else {
        const foreground = process.foregroundProcess?.toLowerCase() ?? ''
        if (isAgentForegroundProcess(foreground, agent, process)) {
          return true
        }
      }
    } catch {
      // Ignore transient PTY inspection failures and keep polling.
    }
    const delayMs = Math.min(120, Math.max(0, deadline - Date.now()))
    if (delayMs > 0) {
      await new Promise<void>((resolve) => window.setTimeout(resolve, delayMs))
    }
  }
  return false
}

export function withDeadline<T>(promise: Promise<T>, timeoutMs: number): Promise<T | null> {
  if (timeoutMs <= 0) {
    return Promise.resolve(null)
  }
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => resolve(null), timeoutMs)
    promise.then(
      (value) => {
        window.clearTimeout(timer)
        resolve(value)
      },
      (error) => {
        window.clearTimeout(timer)
        reject(error)
      }
    )
  })
}
