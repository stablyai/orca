import type { AgentSessionResumeTrigger } from '../../../../shared/agent-session/lifecycle/resume/agent-session-resume-marker'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { JournalSqlDatabase } from '../../../native-chat/agent-session-journal/database/journal-sql-database'
import { recordAgentSessionRuntimeEndAsync } from '../records/agent-session-runtime-end-record'

export type InstalledRuntime = {
  host: StructuredAgentSessionHost
  adapter: { closeAll(): Promise<void> }
  /** Closed last, once every conversation has drained into it. */
  journalDatabase: JournalSqlDatabase
  // Wait for observed adapter exits to publish and all recovery callbacks they raised to settle.
  waitForRecovery: () => Promise<void>
  /** Stop admissions and timers synchronously; join accepted work before closing its sinks. */
  stopBackgroundWork?: () => void | Promise<void>
}

/** Latch the resume-marker trigger: the startup-ordering ratchet requires the quit call without arguments. */
let teardownTrigger: AgentSessionResumeTrigger = 'quit'

export function setStructuredAgentSessionTeardownTrigger(trigger: AgentSessionResumeTrigger): void {
  teardownTrigger = trigger
}

export function structuredAgentSessionTeardownTrigger(): AgentSessionResumeTrigger {
  return teardownTrigger
}

export async function tearDownRuntime(
  installed: InstalledRuntime,
  trigger: AgentSessionResumeTrigger
): Promise<void> {
  // Start durable quit write before any await; process exit fallback still covers abrupt termination.
  const endWrite = recordAgentSessionRuntimeEndAsync(trigger)
  try {
    // Stop delivery before recovery can wake queued sends and start children teardown would kill.
    const backgroundWork = installed.stopBackgroundWork?.()
    installed.host.stopDelivery()
    await backgroundWork
    // Drain an in-flight recovery before stopping children; recovery may still
    // be writing lifecycle rows or acquiring a replacement child.
    await installed.waitForRecovery()
    const failures: unknown[] = []
    // Evict host sessions first so child stop, tail drain, settlement and lease release run with their sinks.
    // closeAll backs up unindexed/refused children; drain their late exit callbacks before closing the database.
    try {
      await installed.host.flushAllStreamedEvents({ trigger })
    } catch (error) {
      failures.push(error)
    }
    try {
      // Backstop for children eviction never took: unindexed acquisitions and refused evictions.
      await installed.adapter.closeAll()
    } catch (error) {
      failures.push(error)
    }
    // A backstop close can still deliver a final exit callback.
    try {
      await installed.waitForRecovery()
    } catch (error) {
      failures.push(error)
    }
    await installed.host.drainStatusWrites()
    if (failures.length === 0) {
      // Close only after all sinks drain and conversations settle.
      await installed.journalDatabase.close()
      return
    }
    if (failures.length === 1) {
      throw failures[0]
    }
    throw new AggregateError(failures, 'structured agent-session runtime teardown failed')
  } finally {
    await endWrite
  }
}
