import type { TuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent'
import { isAgentForegroundProcess } from '../../../../../../shared/agent-status/process/agent-process-recognition'
import { useAppStore } from '@/store/index'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { inspectRuntimeTerminalProcess } from '@/runtime/hosted-terminals/inspection/runtime-terminal-process-inspection'
import { captureRuntimePtyPairing } from '@/runtime/hosted-terminals/identity/runtime-pty-pairing'
import { waitForAgentDraftInputReady } from './agent-draft-readiness'

const SEAM_PTY_IDS_FIELDS = ['ptyIdsByTabId'] as const

export async function waitForAgentDraftInputReadyOnPty(
  ptyId: string,
  timeoutMs: number,
  readySignal: Parameters<typeof waitForAgentDraftInputReady>[2],
  signal?: AbortSignal
) {
  const pairing = captureRuntimePtyPairing(ptyId)
  const ready = await waitForAgentDraftInputReady(ptyId, timeoutMs, readySignal, signal)
  return ready === null || pairing?.isCurrent() === false ? null : { ptyId, ready, pairing }
}

type DraftReadiness = Awaited<ReturnType<typeof waitForAgentDraftInputReadyOnPty>>

export function waitForAgentDraftInputReadyOnTab(args: {
  tabId: string
  spawnTimeoutMs: number
  readinessTimeoutMs: number
  readySignal: Parameters<typeof waitForAgentDraftInputReady>[2]
  launchPty?: Promise<string | null>
}): Promise<DraftReadiness> {
  return new Promise((resolve) => {
    const watches = new Map<
      string,
      { controller: AbortController; readiness: Promise<DraftReadiness> }
    >()
    let settled = false
    let spawnTimer: number | null = null
    let unsubscribeStore: (() => void) | null = null
    const stopWatching = (selected?: string): void => {
      if (spawnTimer !== null) {
        window.clearTimeout(spawnTimer)
        spawnTimer = null
      }
      unsubscribeStore?.()
      unsubscribeStore = null
      for (const [id, watch] of watches) {
        if (id !== selected) {
          watch.controller.abort()
          watches.delete(id)
        }
      }
    }
    const finish = (result: DraftReadiness): void => {
      if (settled) {
        return
      }
      settled = true
      stopWatching()
      resolve(result)
    }
    const watchPty = (ptyId: string): Promise<DraftReadiness> => {
      const existing = watches.get(ptyId)
      if (existing) {
        return existing.readiness
      }
      const controller = new AbortController()
      const readiness = waitForAgentDraftInputReadyOnPty(
        ptyId,
        args.readinessTimeoutMs,
        args.readySignal,
        controller.signal
      ).catch(() => null)
      watches.set(ptyId, { controller, readiness })
      return readiness
    }
    const deliverPty = (ptyId: string): void => {
      if (settled) {
        return
      }
      stopWatching(ptyId)
      void watchPty(ptyId).then(finish)
    }
    const bindFromState = (state: ReturnType<typeof useAppStore.getState>): void => {
      const ptyIds = state.ptyIdsByTabId[args.tabId] ?? []
      if (args.launchPty) {
        // Each pane's readiness attaches before its primary handler drains startup bytes.
        for (const ptyId of ptyIds) {
          watchPty(ptyId)
        }
      } else if (ptyIds[0]) {
        deliverPty(ptyIds[0])
      }
    }
    if (args.launchPty) {
      void args.launchPty.then(
        (ptyId) => (ptyId ? deliverPty(ptyId) : finish(null)),
        () => finish(null)
      )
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
  timeoutMs: number
): Promise<boolean> {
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
      const foreground = process.foregroundProcess?.toLowerCase() ?? ''
      if (isAgentForegroundProcess(foreground, agent)) {
        return true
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
