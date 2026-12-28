#!/usr/bin/env python3
"""LAB ONLY. Adds log lines to a checkout of Orca: when a chat's start passes each point. usage: notes.py <checkout>"""
import os, sys
root = sys.argv[1]
W = 'src/main/native-chat/agent-session-wire/'
NOTE = """import { appendFileSync } from 'node:fs'
import { homedir } from 'node:os'
/** LAB ONLY */
export function labNote(point: string, id: unknown, more: unknown = ''): void {
  try {
    const text = more instanceof Error ? `${more.message} <- ${String(more.cause ?? '')}` : typeof more === 'string' ? more : JSON.stringify(more)
    appendFileSync(`${homedir()}/orca-lab.log`, `${new Date().toISOString().slice(11, 23)} ${process.pid} ${point} ${String(id)} ${String(text).replace(/\\s+/g, ' ').slice(0, 400)}\\n`)
  } catch {}
}
"""
# file -> [(the line it goes before, the note)]; every anchor must be there exactly once.
ADD = {
  W + 'startup/structured-agent-session-start-attempts.ts': [
    ("        if (attempts.pastCeiling(registeredAt)) {", "labNote('D attempt', sessionId, number)"),
    ("        // The last attempt has none after it to start in Ask.", "labNote('C attempt-ended', sessionId, result)"),
    ("      if (!settled.ok && !settled.aborted && (startedFor", "labNote('C start-settled', sessionId, settled)"),
    ("      replay.settled(acquire.signal.aborted ? 'stopped'", "labNote('C start-threw', sessionId, error)"),
  ],
  W + 'delivery/structured-agent-session-delivery-loop.ts': [
    ("    if (this.running.has(sessionId)) {", "labNote('C wake', sessionId)"),
    ("    this.deps.deliveryOrder.parkSends(sessionId)", "labNote('C parked', sessionId)"),
  ],
  'src/main/acp/session/acp-structured-acquire.ts': [
    ("  const prepared = await prepareAcpStructuredLaunch(", "labNote('D prepare', sessionId)"),
    ("  const { launch, acquire: run } = acpToolFreeRun(", "labNote('D prepared', sessionId)"),
  ],
  'src/main/provider-relay/app-provider-relays.ts': [
    ("  await refuseUnprovenUnroutedRun(relay.chatKey)", "labNote('D relay-begin', relay.chatKey)"),
    ("      const current = (mode?: 'existing-only') =>", "labNote('D admitted', chatKey)"),
    ("      const spawned = await trackHostLaunch(", "labNote('B asked', chatKey)"),
    ("      if (!('relayId' in spawned)) {", "labNote('B answered', chatKey, spawned)"),
  ],
  'src/main/provider-relay/provider-relay-unanswered-spawn.ts': [
    ("    const unanswered = spawnMayHaveStarted(error)", "labNote('B failed', chatKey, error)"),
    ("  // Once a listing answered, the window alone decides", "labNote('B refused-for-2-min', chatKey)"),
  ],
  'src/main/daemon/provider-relay/provider-relay-host.ts': [
    ("    const { directory, spawn, reaper } = await this.prepare()", "labNote('A daemon-asked', chatKey)"),
    ("    const managed = spawn(", "labNote('A daemon-spawn', chatKey, relayId)"),
  ],
  'src/main/daemon/provider-relay/provider-relay-spawn-outcome.ts': [
    ("    child.off('error', onError)", "labNote('A daemon-ready', relay.relayId, { started, pid: child.pid, error: failure.error?.message, fenced })"),
  ],
  'src/main/provider-process/provider-ownership-journal.ts': [
    ("  const { owner, leader, watcher } = await proveProviderOwnershipBeforeLaunch(", "labNote('A proving', leaderPid)"),
  ],
  'src/main/provider-process/direct-provider-child.ts': [
    ("    const { leaderPid, watcherPid } = await bootstrap.initial", "labNote('A owner-spawned', this.raw.pid)"),
    ("    this.writerPid = leaderPid", "labNote('A leader', leaderPid, `owner ${this.raw.pid}`)"),
    ("    bootstrap.checkGated()", "labNote('A proven', leaderPid)"),
    ("    if (errno !== null) {", "labNote('A running', leaderPid, { errno })"),
    ("      onError(error)", "labNote('A failed', this.raw.pid, error)"),
  ],
}
D = 'src/shared/process-observation/darwin/'
if 'reads' in sys.argv[2:]:
  # Each single process read of the ownership check, and why it took another way.
  ADD['src/main/provider-process/provider-process-row-read.ts'] = [
    ("  const deadline = monotonicNow() + PROCESS_ROW_TIMEOUT_MS", "labNote('R row', pid, { preciseOnly, healthy: isNativeReaderHealthy() })"),
    ("  if (addon?.isTableStalled?.()) {", "labNote('R row-fallback', pid, { preciseOnly, healthy: isNativeReaderHealthy() })"),
  ]
  ADD[D + 'libproc-native-reads.ts'] = [
    ("        addon.readProcessTable(query).then(resolve, reject)", "labNote('R submit', JSON.stringify(query.pids ?? 'all'), { outstanding: outstandingReads })"),
    ("      noteSettled(true)", "labNote('R settled', JSON.stringify(query.pids ?? 'all'), 'ok')"),
    ("      noteSettled(false, isProcessQueryStalledError(error))", "labNote('R settled', JSON.stringify(query.pids ?? 'all'), error)"),
    ("    if (settled === DEADLINE_PASSED) {", "labNote('R waited', JSON.stringify(query.pids ?? 'all'), settled === DEADLINE_PASSED ? 'deadline' : { ok: settled.ok })"),
    ("          console.warn('[process-table] libuv pool stalled; using ps for 30s')", "labNote('R pool-stalled', '-')"),
  ]
  ADD[D + 'libproc-ps-fallback.ts'] = [
    ("        const spawnedAtMs = monotonicNow()", "labNote('R ps-fork', spec.args.at(-1), { live: liveFallbackPs })"),
    ("      if (!served) {", "labNote('R ps-turn', spec.args.at(-1), served ? 'got one' : 'none before the deadline')"),
  ]
  # Lets one build run with and without the reuse of a version answer (#85760).
  p = os.path.join(root, 'src/main/runtime/agent-session/launch/structured-agent-launch-support.ts'); t = open(p).read()
  assert t.count('const READY_REUSE_MS = 2_000') == 1
  open(p, 'w').write(t.replace('const READY_REUSE_MS = 2_000', "const READY_REUSE_MS = Number(process.env.LAB_READY_REUSE_MS ?? 2_000)"))
open(os.path.join(root, 'src/shared/lab-note.ts'), 'w').write(NOTE)
for path, notes in ADD.items():
    full = os.path.join(root, path); text = open(full).read()
    for anchor, note in notes:
        spots = [i for i in range(len(text)) if text.startswith(anchor, i) and (i == 0 or text[i - 1] == '\n')]
        if len(spots) != 1: sys.exit(f'{path}: {len(spots)} times: {anchor}')
        indent = anchor[: len(anchor) - len(anchor.lstrip())]
        text = text[: spots[0]] + f'{indent}{note}\n' + text[spots[0]:]
    up = os.path.relpath('src/shared/lab-note', os.path.dirname(path))
    open(full, 'w').write(f"import {{ labNote }} from '{up}'\n" + text)
print('notes added to', len(ADD), 'files')
