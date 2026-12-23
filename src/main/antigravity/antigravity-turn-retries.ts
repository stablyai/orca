import { watch, type FSWatcher } from 'node:fs'
import { join } from 'node:path'
import type { AcpTurnRetryObserverFactory } from '../acp/launch/acp-launch-observers'
import { mapProviderRetryTurnActivity } from '../native-chat/agent-session-wire/providers/provider-retry-activity'
import { readRegularLogTail } from './antigravity-oauth-network-error'
import { resolveAntigravityBrainDir } from './antigravity-brain-paths'

// agy logs the delay here but omits it from session/update and transcript.jsonl.
const RETRY =
  /^[IWE](\d{2})(\d{2}) (\d{2}):(\d{2}):(\d{2})\.(\d{3})\d{3}\s+\d+ machine_generate\.go:\d+\] Run: attempt ([1-9]\d{0,5}) failed \((.+)\), retrying in (?:(\d+)m)?(\d+(?:\.\d+)?)(ms|s)$/

// Only fixed diagnostics may leave the host. Go errors can contain URLs, credentials and local addresses.
function networkCause(detail: string): string | undefined {
  if (/stream idle timeout/i.test(detail)) {
    return 'Stream idle timeout'
  }
  if (/deadline exceeded|timed? out|timeout/i.test(detail)) {
    return 'Request timed out'
  }
  if (/connection refused/i.test(detail)) {
    return 'Connection refused'
  }
  if (/broken pipe|connection reset|connection closed|\bEOF\b/i.test(detail)) {
    return 'Connection closed'
  }
  return undefined
}

export function antigravityRetryFromLog(text: string, since: number) {
  const lines = text.split(/\r?\n/)
  // An incomplete final line will be read again on the next write.
  for (let i = lines.length - 2; i >= 0; i--) {
    const match = RETRY.exec(lines[i]!)
    if (!match) {
      continue
    }
    const [, month, day, hour, minute, second, millis, attempt, detail, minutes, seconds, unit] =
      match
    const date = new Date(since)
    // agy omits the year. Pick the month nearest to the last progress or retry, in either direction.
    const logMonth = Number(month) - 1
    const yearOffset = Math.round((date.getMonth() - logMonth) / 12)
    date.setFullYear(date.getFullYear() + yearOffset, logMonth, Number(day))
    date.setHours(Number(hour), Number(minute), Number(second), Number(millis))
    const observedAt = date.getTime()
    const delayMs = Number(minutes ?? 0) * 60_000 + Number(seconds) * (unit === 'ms' ? 1 : 1000)
    const rawMessage = networkCause(detail!)
    if (!rawMessage || observedAt <= since || !Number.isFinite(delayMs)) {
      return
    }
    return {
      observedAt,
      activity: mapProviderRetryTurnActivity({
        attempt: Number(attempt),
        observedAt,
        delayMs,
        connectionError: true,
        rawMessage
      })
    }
  }
  return undefined
}

export const observeAntigravityTurnRetries: AcpTurnRetryObserverFactory = ({ launch, publish }) => {
  // Only watch the dedicated store prepared by Orca, never a shared home or a custom log.
  const args = launch.sessionStoreArgs
  if (!args?.includes('--app-data-dir')) {
    return null
  }
  const dir = join(resolveAntigravityBrainDir({ args, env: launch.env }), '..', 'log')
  let since = Date.now()
  let disposed = false
  let visible = false
  let watcher: FSWatcher
  let pending: ReturnType<typeof setTimeout> | undefined
  async function read(name: string): Promise<void> {
    const tail = await readRegularLogTail(join(dir, name), since)
    if (!tail || disposed) {
      return
    }
    const notice = antigravityRetryFromLog(tail.text, since)
    if (notice && notice.observedAt <= Date.now()) {
      since = notice.observedAt
      visible = true
      publish(notice.activity)
    }
  }
  function clearHint(): void {
    if (visible) {
      visible = false
      publish(null)
    }
  }
  function dispose(): void {
    disposed = true
    clearTimeout(pending)
    watcher.close()
    clearHint()
  }
  try {
    watcher = watch(dir, { persistent: false }, (_, name) => {
      if (disposed || pending || !name || !/^acp-server-\d{8}_\d{6}-\d+\.log$/.test(name)) {
        return
      }
      pending = setTimeout(() => {
        pending = undefined
        void read(name).catch(() => undefined)
      }, 150)
      pending.unref()
    })
    watcher.on('error', dispose)
  } catch {
    return null
  }
  return {
    progress() {
      since = Date.now()
      clearHint()
    },
    dispose
  }
}
