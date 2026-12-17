import { isHostShuttingDown } from '../../startup/quit/host-shutdown-state'

/** Warm the launch ledger only after startup settles and a launch-capable client connects; admission still opens it on demand. */
export type AgentLaunchRecordWarmupGate = {
  startupSettled(): void
  launchClientReady(): void
  cancel(): void
}

export function createAgentLaunchRecordWarmupGate(args: {
  isOpen: () => boolean
  open: () => Promise<unknown>
  isShuttingDown?: () => boolean
}): AgentLaunchRecordWarmupGate {
  const isShuttingDown = args.isShuttingDown ?? isHostShuttingDown
  let startupSettled = false
  let launchClientReady = false
  let cancelled = false
  let warming = false
  const warmIfUseful = (): void => {
    if (
      cancelled ||
      warming ||
      !startupSettled ||
      !launchClientReady ||
      isShuttingDown() ||
      args.isOpen()
    ) {
      return
    }
    warming = true
    void (async () => {
      const { hasExistingChatJournal } =
        await import('../agent-session/records/agent-session-record-store-serving')
      if (!(await hasExistingChatJournal())) {
        return
      }
      if (cancelled || isShuttingDown() || args.isOpen()) {
        return
      }
      await args.open()
    })()
      .catch((error: unknown) => {
        // Admission retries the open if warmup fails.
        console.warn('[agent-launch] could not open the launch record ahead of a launch', error)
      })
      .finally(() => {
        warming = false
      })
  }
  return {
    startupSettled: () => {
      if (cancelled || isShuttingDown()) {
        return
      }
      startupSettled = true
      warmIfUseful()
    },
    launchClientReady: () => {
      if (cancelled || isShuttingDown()) {
        return
      }
      launchClientReady = true
      warmIfUseful()
    },
    cancel: () => {
      cancelled = true
    }
  }
}
