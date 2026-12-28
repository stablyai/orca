// Workload setup & validation for combined-load: legacy main-process counters, or window-side per-part and memory-phase proof.
import { createChatBurst } from './fleet-gate-launch-burst.mjs'

export const COMBINED_TERMINALS = 25
export const COMBINED_CHATS = 25

const CHAT_STAGGER_BATCH = 5
const CHAT_STAGGER_MS = 1_000
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export async function resolveTerminalPtyIds(page, terminals, knownPtyIds = []) {
  const fromStore = await page.evaluate((entries) => {
    const state = window.__store.getState()
    const ids = []
    for (const { worktreeId, tabId } of entries) {
      const tab = (state.tabsByWorktree?.[worktreeId] ?? []).find((entry) => entry.id === tabId)
      const layout = tabId ? state.terminalLayoutsByTabId?.[tabId] : null
      const leafId = layout?.activeLeafId
      const tabPtys = tabId ? state.ptyIdsByTabId?.[tabId] : null
      const ptyId =
        (leafId ? layout?.ptyIdsByLeafId?.[leafId] : null) ??
        Object.values(layout?.ptyIdsByLeafId ?? {})[0] ??
        (Array.isArray(tabPtys) ? tabPtys[0] : null) ??
        tab?.ptyId ??
        null
      if (typeof ptyId === 'string' && ptyId.length > 0 && !ids.includes(ptyId)) {
        ids.push(ptyId)
      }
    }
    return ids
  }, terminals)
  return [...new Set([...knownPtyIds, ...fromStore])]
}

export async function startStaggeredChatBurst(page, total, offset, prompt) {
  const merged = { requested: 0, sessionIds: [], sessions: [], refused: [] }
  const startedAt = Date.now()
  for (let batchIndex = 0; batchIndex * CHAT_STAGGER_BATCH < total; batchIndex += 1) {
    const done = batchIndex * CHAT_STAGGER_BATCH
    if (batchIndex > 0) {
      await sleep(Math.max(0, startedAt + batchIndex * CHAT_STAGGER_MS - Date.now()))
    }
    const batch = await createChatBurst(
      page,
      Math.min(CHAT_STAGGER_BATCH, total - done),
      offset + done,
      prompt
    )
    merged.requested += batch.requested
    merged.sessionIds.push(...batch.sessionIds)
    merged.sessions.push(...batch.sessions)
    merged.refused.push(...batch.refused)
  }
  return merged
}

const MIN_TYPING_SAMPLES = 2
const MIN_ACTIVE_TITLE_STREAMS = 20
const MIN_ACTIVE_CHATS = 20
const MIN_SIDE_EFFECT_PER_SEC = 40
// 25 streaming chats emit ~10 status transitions/s on agentSession.subscribeStatus (~2 per 5s tool cycle).
const MIN_CHAT_SUBSCRIPTION_PER_SEC = 10
const MIN_WINDOW_CHAT_PER_SEC = 6
const MIN_PART_CHAT_PER_SEC = 2
const MIN_PART_ACTIVE_CHATS = 3
const MIN_MEMORY_CHAT_PER_SEC = 4
const MIN_MEMORY_ACTIVE_CHATS = 5

/** Counts streaming chat status frames (falling back to subscription frames only for legacy snapshots). */
function countSubscriptionMessages(main) {
  if (typeof main?.chatStatusFrames === 'number') {
    return main.chatStatusFrames
  }
  let total = 0
  for (const [channel, bucket] of Object.entries(main?.outByChannel ?? {})) {
    if (channel.startsWith('runtime:subscription:')) {
      total += bucket?.n ?? 0
    }
  }
  return total
}

function checkLoadSlice(problems, label, slice, secs, { minChatPerSec, minActiveChats }) {
  const ptyRate = secs > 0 ? slice.ptySideEffects / secs : 0
  if (ptyRate < MIN_SIDE_EFFECT_PER_SEC) {
    problems.push(
      `${label}: streaming terminal side-effects dropped (${String(Math.round(ptyRate))}/s < ${String(MIN_SIDE_EFFECT_PER_SEC)}/s)`
    )
  } else if (slice.activeTerminals < MIN_ACTIVE_TITLE_STREAMS) {
    problems.push(
      `${label}: only ${String(slice.activeTerminals)} of ${String(COMBINED_TERMINALS)} streaming terminals emitted`
    )
  }
  const chatRate = secs > 0 ? slice.chatStatusFrames / secs : 0
  if (chatRate < minChatPerSec) {
    problems.push(
      `${label}: streaming chat updates dropped (${String(Math.round(chatRate))}/s < ${String(minChatPerSec)}/s)`
    )
  } else if (slice.activeChats < minActiveChats) {
    problems.push(
      `${label}: only ${String(slice.activeChats)} of ${String(COMBINED_CHATS)} started chats emitted`
    )
  }
}

/** Validates combined-load workload, echo delivery, streaming progress, probes, and teardown. */
export function validateCombinedLoadRun({
  startedTerminals,
  resolvedTerminalPtyIds = null,
  activeTitleStreams,
  chatBurst,
  launchedChats,
  terminalResult,
  composerResult,
  segments,
  memoryLoadProof = null,
  expectMemory = false,
  appMemory = null,
  useWindowLoadChecks = false,
  renderer,
  cleanupSummary
}) {
  const problems = []
  if (startedTerminals < COMBINED_TERMINALS) {
    problems.push(
      `only ${String(startedTerminals)} of ${String(COMBINED_TERMINALS)} streaming terminals started`
    )
  }
  if (useWindowLoadChecks && (resolvedTerminalPtyIds ?? 0) < COMBINED_TERMINALS) {
    problems.push(
      `only ${String(resolvedTerminalPtyIds ?? 0)} of ${String(COMBINED_TERMINALS)} streaming terminal PTYs resolved`
    )
  }
  const createdChats = chatBurst?.sessionIds?.length ?? 0
  const refusedChats = chatBurst?.refused?.length ?? 0
  if (
    (chatBurst?.requested ?? 0) < COMBINED_CHATS ||
    createdChats < COMBINED_CHATS ||
    refusedChats > 0 ||
    launchedChats < COMBINED_CHATS
  ) {
    problems.push(
      `streaming chat launch incomplete (created ${String(createdChats)}/${String(COMBINED_CHATS)}, launched ${String(launchedChats)}/${String(COMBINED_CHATS)}, refused ${String(refusedChats)})`
    )
  }
  if (activeTitleStreams < MIN_ACTIVE_TITLE_STREAMS) {
    problems.push(
      `only ${String(activeTitleStreams)} of ${String(COMBINED_TERMINALS)} streaming terminals reached renderer title consumers`
    )
  }
  for (const [label, res] of [
    ['terminal', terminalResult],
    ['composer', composerResult]
  ]) {
    if (res.error) {
      problems.push(`${String(label)}: ${String(res.error)}`)
    } else if ((res.stalled ?? 0) > 0) {
      problems.push(
        `${String(label)}: ${String(res.stalled)} of ${String(res.sent ?? res.stalled)} keystroke(s) timed out without echoing (${String(res.echoed ?? 0)} echoed)`
      )
    } else if ((res.echoed ?? 0) < MIN_TYPING_SAMPLES) {
      problems.push(
        `${String(label)}: only ${String(res.echoed ?? 0)} of ${String(MIN_TYPING_SAMPLES)} echoed keys`
      )
    } else if ((res.samples?.length ?? 0) < MIN_TYPING_SAMPLES) {
      problems.push(
        `${String(label)}: only ${String(res.samples?.length ?? 0)} of ${String(MIN_TYPING_SAMPLES)} typing samples`
      )
    }
  }
  for (const seg of segments) {
    if (!useWindowLoadChecks) {
      const secs = seg.elapsedMs > 0 ? seg.elapsedMs / 1_000 : 0
      const sideEffectRate =
        secs > 0 ? (seg.main?.outByChannel?.['pty:sideEffect']?.n ?? 0) / secs : 0
      if (sideEffectRate < MIN_SIDE_EFFECT_PER_SEC) {
        problems.push(
          `${String(seg.name)}: streaming terminal side-effects dropped (${String(Math.round(sideEffectRate))}/s < ${String(MIN_SIDE_EFFECT_PER_SEC)}/s)`
        )
      }
      const chatRate = secs > 0 ? countSubscriptionMessages(seg.main) / secs : 0
      if (chatRate < MIN_CHAT_SUBSCRIPTION_PER_SEC) {
        problems.push(
          `${String(seg.name)}: streaming chat updates dropped (${String(Math.round(chatRate))}/s < ${String(MIN_CHAT_SUBSCRIPTION_PER_SEC)}/s)`
        )
      }
      continue
    }
    const proof = seg.renderer?.loadProof
    if (!proof?.ptySideEffectCounted || !proof?.chatStatusCounted || !Array.isArray(proof.parts)) {
      problems.push(`${String(seg.name)}: window load proof unavailable`)
      continue
    }
    const secs = proof.durationMs > 0 ? proof.durationMs / 1_000 : 0
    checkLoadSlice(problems, String(seg.name), proof, secs, {
      minChatPerSec: MIN_WINDOW_CHAT_PER_SEC,
      minActiveChats: MIN_ACTIVE_CHATS
    })
    const partSecs = proof.parts.length > 0 ? secs / proof.parts.length : 0
    proof.parts.forEach((part, index) => {
      checkLoadSlice(
        problems,
        `${String(seg.name)} part ${String(index + 1)}/${String(proof.parts.length)}`,
        part,
        partSecs,
        { minChatPerSec: MIN_PART_CHAT_PER_SEC, minActiveChats: MIN_PART_ACTIVE_CHATS }
      )
    })
  }
  if (expectMemory) {
    if (!appMemory) {
      problems.push('app memory sample unavailable under load')
    }
    for (const [label, proof] of [
      ['before memory', memoryLoadProof?.before],
      ['after memory', memoryLoadProof?.after]
    ]) {
      if (!proof?.ptySideEffectCounted || !proof?.chatStatusCounted) {
        problems.push(`${label}: window load proof unavailable`)
      } else {
        checkLoadSlice(problems, label, proof, proof.durationMs / 1_000, {
          minChatPerSec: MIN_MEMORY_CHAT_PER_SEC,
          minActiveChats: MIN_MEMORY_ACTIVE_CHATS
        })
      }
    }
  }
  if (!renderer || renderer.taskDurationSec === null) {
    problems.push('renderer TaskDuration unavailable')
  }
  if (!renderer || renderer.frameCount === 0) {
    problems.push('no animation frames observed (display not painting)')
  }
  if ((cleanupSummary?.failedSleeps ?? 0) > 0) {
    problems.push(
      `failed to stop ${String(cleanupSummary.failedSleeps)} streaming chat workspace(s) during cleanup`
    )
  }
  return problems
}
