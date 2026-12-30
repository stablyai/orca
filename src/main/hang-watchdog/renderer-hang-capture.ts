import { app, webContents, type BrowserWindow, type WebFrameMain } from 'electron'
import { getSystemPowerTimestamps } from '../power/system-power-lifecycle'
import { resolveObservabilityConsent } from '../observability'
import { getCanonicalUserDataPath } from '../persistence/loading-store/user-data-path'
import { emptyHangStacks, topHangStacks, type HangStack } from './hang-stacks'
import { reduceRendererHangStack } from './renderer-hang-stack'
import {
  publishRendererHang,
  recordLateStack,
  type RendererHangRecord
} from './renderer-hang-records'

type Episode = {
  record: RendererHangRecord
  startedAt: number
  firstSample?: { at: number; cpu: number }
  deadline: number
  attempts: number
  candidates: HangStack[]
  timer?: ReturnType<typeof setTimeout>
  deadlineTimer?: ReturnType<typeof setTimeout>
  identity?: { rph: number; pid: number; creationTime: number }
}
type Pending = {
  requestId: number
  contentsId: number
  episodeId: string
  pid: number
  creationTime: number
  anchor: WebFrameMain
  sentAt: number
  record: RendererHangRecord
}
const episodes = new Map<number, Episode>()
const pending = new Map<string, Pending>()
let requestSequence = 0
let listening = false

function snapshotProcesses(): Map<number, Electron.ProcessMetric> | null {
  try {
    const metrics = app.getAppMetrics()
    return new Map(metrics.map((item) => [item.pid, item]))
  } catch {
    return null
  }
}

function reconcile(snapshot: Map<number, Electron.ProcessMetric> | null): void {
  if (!snapshot) {
    return
  }
  for (const [key, owner] of pending) {
    const current = snapshot.get(owner.pid)?.creationTime
    if (current === undefined || (current > 0 && current !== owner.creationTime)) {
      pending.delete(key)
    }
  }
}
function publish(episode: Episode, status: RendererHangRecord['status']): Promise<void> {
  const stacks = topHangStacks(episode.candidates, episode.record.validSamples)
  episode.record = { ...episode.record, stacks, status }
  return publishRendererHang(getCanonicalUserDataPath(), episode.record)
}
function samplePendingCpu(episode: Episode): void {
  const { identity, firstSample } = episode
  if (!identity || !firstSample || !resolveObservabilityConsent().localFileEnabled) {
    return
  }
  const metric = snapshotProcesses()?.get(identity.pid)
  const cpu = metric?.cpu.cumulativeCPUUsage
  if (
    metric?.creationTime !== identity.creationTime ||
    cpu === undefined ||
    !Number.isFinite(cpu) ||
    cpu < firstSample.cpu
  ) {
    return
  }
  episode.record.processCpuMs = Math.round((cpu - firstSample.cpu) * 1000)
  episode.record.sampleElapsedMs = Math.round(performance.now() - firstSample.at)
}

function stopEpisode(contentsId: number, id: string, deadline = false): void {
  const episode = episodes.get(contentsId)
  if (!episode || episode.record.id !== id) {
    return
  }
  if (episode.timer) {
    clearTimeout(episode.timer)
  }
  if (episode.deadlineTimer) {
    clearTimeout(episode.deadlineTimer)
  }
  const waiting = [...pending.values()].some((owner) => owner.episodeId === id)
  if (deadline && waiting && !episode.record.stacks.length) {
    samplePendingCpu(episode)
  }
  episode.record.completedAt = Date.now()
  publish(
    episode,
    episode.record.stacks.length
      ? 'captured'
      : waiting
        ? 'request-pending'
        : episode.record.status === 'collecting'
          ? 'stopped'
          : episode.record.status
  )
  episodes.delete(contentsId)
}

function settle(key: string, requestId: number, raw: unknown, rejected: boolean): void {
  const owner = pending.get(key)
  if (!owner || owner.requestId !== requestId) {
    return
  }
  const active = process.platform === 'win32' ? episodes.get(owner.contentsId) : undefined
  if (active?.record.id === owner.episodeId && performance.now() >= active.deadline) {
    stopEpisode(owner.contentsId, owner.episodeId, true)
  }
  pending.delete(key)
  const episode = episodes.get(owner.contentsId)
  if (!episode || episode.record.id !== owner.episodeId) {
    if (
      process.platform !== 'win32' ||
      rejected ||
      !resolveObservabilityConsent().localFileEnabled
    ) {
      return
    }
    const delay = Math.round(performance.now() - owner.sentAt)
    const { frames, truncated } = reduceRendererHangStack(raw)
    const metric = frames.length ? snapshotProcesses()?.get(owner.pid) : undefined
    if (metric?.creationTime === owner.creationTime) {
      const stacks = [{ frames, count: 1, hot: false }]
      recordLateStack(
        { ...owner.record, status: 'captured', stacks, samples: 1, validSamples: 1, truncated },
        delay
      )
    }
    return
  }
  if (!resolveObservabilityConsent().localFileEnabled || performance.now() >= episode.deadline) {
    stopEpisode(owner.contentsId, owner.episodeId)
    return
  }
  const result = rejected
    ? { frames: [], status: 'failed' as const, truncated: false }
    : reduceRendererHangStack(raw)
  episode.record.samples++
  episode.record.truncated ||= result.truncated
  if (result.frames.length) {
    episode.record.validSamples++
    const signature = JSON.stringify(result.frames)
    const existing = episode.candidates.find((stack) => JSON.stringify(stack.frames) === signature)
    if (existing) {
      existing.count++
    } else {
      episode.candidates.push({ frames: result.frames, count: 1, hot: false })
    }
  }
  publish(episode, result.status)
  if (episode.attempts < 5) {
    episode.timer = setTimeout(() => request(owner.contentsId, owner.episodeId), 1000)
  } else {
    stopEpisode(owner.contentsId, owner.episodeId)
  }
}

function request(contentsId: number, episodeId: string): void {
  const episode = episodes.get(contentsId)
  if (!episode || episode.record.id !== episodeId) {
    return
  }
  if (
    episode.attempts >= 5 ||
    performance.now() >= episode.deadline ||
    !resolveObservabilityConsent().localFileEnabled
  ) {
    stopEpisode(contentsId, episodeId)
    return
  }
  const contents = webContents.fromId(contentsId)
  if (!contents || contents.isDestroyed() || contents.isDevToolsOpened()) {
    stopEpisode(contentsId, episodeId)
    return
  }
  let frame: WebFrameMain
  let rph: number
  let pid: number
  try {
    frame = contents.mainFrame
    rph = frame.processId
    pid = frame.osProcessId
  } catch {
    stopEpisode(contentsId, episodeId)
    return
  }
  const metrics = episode.identity ? null : snapshotProcesses()
  if (!episode.identity) {
    reconcile(metrics)
  }
  if (episode.identity && (episode.identity.rph !== rph || episode.identity.pid !== pid)) {
    stopEpisode(contentsId, episodeId)
    return
  }
  const metric = metrics?.get(pid)
  const creationTime = episode.identity?.creationTime ?? metric?.creationTime
  if (!creationTime || !Number.isFinite(creationTime) || creationTime <= 0) {
    publish(episode, 'unavailable')
    stopEpisode(contentsId, episodeId)
    return
  }
  const key = `${rph}:${pid}:${creationTime}`
  episode.identity = { rph, pid, creationTime }
  if (pending.has(key) || [...pending.values()].some((owner) => owner.contentsId === contentsId)) {
    publish(episode, 'process-capture-pending')
    stopEpisode(contentsId, episodeId)
    return
  }
  const requestId = ++requestSequence
  const sentAt = performance.now()
  if (process.platform === 'win32' && metric) {
    episode.record.requestDelayMs = Math.round(sentAt - episode.startedAt)
    const cpu = metric.cpu.cumulativeCPUUsage
    if (cpu !== undefined && Number.isFinite(cpu) && cpu >= 0) {
      episode.firstSample = { at: sentAt, cpu }
    }
  }
  const owner = { requestId, contentsId, episodeId, pid, creationTime, anchor: frame }
  pending.set(key, { ...owner, sentAt, record: episode.record })
  episode.attempts++
  try {
    void frame.collectJavaScriptCallStack().then(
      (raw) => settle(key, requestId, raw, false),
      () => settle(key, requestId, undefined, true)
    )
  } catch {
    settle(key, requestId, undefined, true)
  }
}

export function startRendererHangCapture(window: BrowserWindow): { stop: () => void } | null {
  if (!resolveObservabilityConsent().localFileEnabled || window.isDestroyed()) {
    return null
  }
  const contents = window.webContents
  if (contents.isDestroyed() || contents.isDevToolsOpened()) {
    return null
  }
  const contentsId = contents.id
  if (episodes.has(contentsId)) {
    return null
  }
  if (!listening) {
    listening = true
    app.on('render-process-gone', (_event, contents) => {
      if ([...pending.values()].some((owner) => owner.contentsId === contents.id)) {
        reconcile(snapshotProcesses())
      }
    })
  }
  const startedAt = performance.now()
  const detectedAt = Date.now()
  const id = `${process.pid}:${detectedAt}:${contentsId}`
  const episode: Episode = {
    record: {
      ...emptyHangStacks(),
      id,
      parentPid: process.pid,
      windowId: window.id,
      detectedAt,
      status: 'collecting'
    },
    startedAt,
    deadline: startedAt + 5000,
    attempts: 0,
    candidates: []
  }
  if (process.platform === 'win32') {
    episode.record.visible = window.isVisible()
    episode.record.focused = window.isFocused()
    const { lastResumeAtMs } = getSystemPowerTimestamps()
    if (lastResumeAtMs !== null) {
      episode.record.resumeAgeMs = Math.round(startedAt - lastResumeAtMs)
    }
  }
  episodes.set(contentsId, episode)
  void publish(episode, 'collecting').then(() => request(contentsId, id))
  // Logical expiry leaves the single physical request/anchor owned until settlement or death.
  if (episodes.get(contentsId) === episode) {
    episode.deadlineTimer = setTimeout(() => stopEpisode(contentsId, id, true), 5000)
    episode.deadlineTimer.unref()
  }
  return { stop: () => stopEpisode(contentsId, id) }
}
