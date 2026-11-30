import { fetchMobileWebBundle } from '../../transport/web-bundle/mobile-web-bundle-fetch'
import type { MobileWebBundleManifestReply } from '../../transport/web-bundle/mobile-web-bundle-reply-schemas'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { GenerationStore, StagedGeneration } from '../generations/generation-store'
import type { createShellPageDeadline } from './shell-page-deadline'
import {
  DOCUMENT_LOAD_DEADLINE_MS,
  PAGE_READY_DEADLINE_MS,
  type MobileWebShellRuntime
} from './mobile-web-shell-runtime'
import { generationDirectoryPath } from '../generations/generation-store-file-system'
import type {
  MobileWebShellEffectTag,
  MobileWebShellSessionEffect,
  MobileWebShellSessionEvent
} from './mobile-web-shell-session-contract'
import { updateFailureCauseOf } from '../update-recovery/mobile-web-shell-update-failure'
import {
  CACHE_WRITE_FAILED,
  NO_CONNECTION,
  openCache,
  readManifest,
  UNRECOGNISED
} from './mobile-web-shell-session-reads'

type FetchArgs = {
  client: RpcClient
  store: GenerationStore
  hostKey: string
  tag: MobileWebShellEffectTag
  // The controller set its owner aborts: the flow's for a download, the check's for a stage.
  downloads: Set<AbortController>
  opened?: MobileWebBundleManifestReply
  send: (event: MobileWebShellSessionEvent) => void
  isCurrent: () => boolean
}

// Fetch, verify and stage a build, then hand it to `land`; an abandoned screen stages nothing and hears nothing.
async function fetchAndStage(
  args: FetchArgs,
  foreground: boolean,
  // `abandoned` stays live after staging, for a land that waits on the store queue.
  land: (staged: StagedGeneration, abandoned: () => boolean) => Promise<void>
): Promise<void> {
  const { client, store, hostKey, tag, send, isCurrent } = args
  const controller = new AbortController()
  const abandoned = (): boolean => controller.signal.aborted || !isCurrent()
  args.downloads.add(controller)
  // After verified fetch, failures belong to local staging/commit.
  let fetchedWhole = false
  try {
    // Unavailable reuse is a cache miss, not a download failure.
    const reusable = await store
      .openReusableAssets(hostKey, args.opened?.manifest)
      .catch(() => undefined)
    const fetched = await fetchMobileWebBundle({
      client,
      signal: controller.signal,
      ...(foreground && 'flow' in tag
        ? {
            onProgress: (progress) => send({ type: 'fetch-progress', flow: tag.flow, ...progress })
          }
        : {}),
      reusable,
      opened: args.opened
    })
    // Recheck abort after fetch’s last read so an abandoned screen cannot stage a generation.
    if (abandoned()) {
      return
    }
    fetchedWhole = true
    if (foreground && 'flow' in tag) {
      send({ type: 'download-staged', flow: tag.flow })
    }
    const staged = await store.stageGeneration(hostKey, fetched, controller.signal, reusable)
    // Recheck after staging: abort may remove tmp, but cannot undo a commit’s activation/index changes.
    if (abandoned()) {
      await store.abortStagedGeneration(staged).catch(() => undefined)
      return
    }
    await land(staged, abandoned)
  } catch (error) {
    if (!abandoned()) {
      send({
        type: 'download-failed',
        ...tag,
        cause: fetchedWhole ? CACHE_WRITE_FAILED : updateFailureCauseOf(error)
      })
    }
  } finally {
    args.downloads.delete(controller)
  }
}

export async function download(
  args: Omit<FetchArgs, 'client' | 'tag'> & {
    client: RpcClient | null
    flow: number
    runtime: MobileWebShellRuntime
    startedAt: number
  }
): Promise<void> {
  const { client, store, flow, runtime, send } = args
  if (client === null) {
    send({ type: 'download-failed', flow, cause: NO_CONNECTION })
    return
  }
  await fetchAndStage({ ...args, client, tag: { flow } }, true, async (staged) => {
    const committed = await store.commitGeneration(staged)
    send({
      type: 'activated',
      flow,
      generationDirectory: generationDirectoryPath(committed.directory),
      sessionId: runtime.mintSessionId(),
      buildId: committed.buildId,
      totalBytes: committed.manifest.totalBytes,
      elapsedMs: runtime.now() - args.startedAt
    })
  })
}

// Stage a newer build behind a running page and leave its commit to an entry with no readers.
export async function stageUpdate(
  args: Omit<FetchArgs, 'client' | 'tag'> & { client: RpcClient | null; check: number }
): Promise<void> {
  const { client, store, hostKey, check, send, opened, isCurrent } = args
  if (client === null || opened === undefined) {
    send({ type: 'download-failed', check, cause: NO_CONNECTION })
    return
  }
  // Wait out another page fetching it, and skip it once staged; restaging would rewrite the waiting tree.
  const leaving = new AbortController()
  args.downloads.add(leaving)
  let claim: Awaited<ReturnType<GenerationStore['claimUpdate']>>
  try {
    claim = await store.claimUpdate(hostKey, opened.manifest.buildId)
  } catch {
    // An unexpected refusal still ends the check, with evidence rather than silence.
    if (!leaving.signal.aborted && isCurrent()) {
      send({ type: 'download-failed', check, cause: UNRECOGNISED })
    }
    return
  } finally {
    args.downloads.delete(leaving)
  }
  // Silence every outcome once the check or its document is gone.
  if (leaving.signal.aborted || !isCurrent()) {
    if (claim.kind === 'claimed') {
      claim.release()
    }
    return
  }
  if (claim.kind !== 'claimed') {
    send({ type: 'update-claim', check, result: claim.kind })
    return
  }
  const buildId = opened.manifest.buildId
  try {
    await fetchAndStage({ ...args, client, tag: { check } }, false, async (staged, abandoned) => {
      // Waiting before the claim is released, so a page waiting on this claim reads already-staged. The
      // queued step rechecks currentness; an abandoned stage is retired there and reports nothing.
      if (await store.deferCommit(staged, () => !abandoned())) {
        send({ type: 'update-staged', check, buildId })
      }
    })
  } finally {
    claim.release()
  }
}

type ShellPageDeadline = ReturnType<typeof createShellPageDeadline>

// The reply a flow's download or a check's stage reads windows from, keyed by the one that asked.
export type FlowManifest = {
  readonly tag: MobileWebShellEffectTag
  readonly opened: MobileWebBundleManifestReply
}

function sameTag(left: MobileWebShellEffectTag, right: MobileWebShellEffectTag): boolean {
  return 'check' in left
    ? 'check' in right && left.check === right.check
    : 'flow' in right && left.flow === right.flow
}

export type ShellEffectContext = {
  store: GenerationStore
  client: RpcClient | null
  hostId: string
  hostKey: string
  runtime: MobileWebShellRuntime
  flow: number
  startedAt: number
  // Abort abandoned downloads to release their four host read slots.
  downloads: Set<AbortController>
  // A background check's controllers: a remount keeps them, a replaced check or host aborts them.
  checkDownloads: Set<AbortController>
  // The one live page deadline; it counts only foreground time.
  deadline: ShellPageDeadline
  // The flow's or check's manifest reply, so its download reads windows without asking for the manifest again.
  manifest: { current: FlowManifest | null }
  send: (event: MobileWebShellSessionEvent) => void
  // This shell's epoch and session still accept the completion tagged so.
  isCurrent: (tag: MobileWebShellEffectTag) => boolean
}

// Run one reducer effect; the caller's epoch fence keeps abandoned results out of a replacement session.
export async function runShellEffect(
  effect: MobileWebShellSessionEffect,
  context: ShellEffectContext
): Promise<void> {
  const { store, client, hostId, hostKey, runtime, flow, send } = context
  switch (effect.kind) {
    case 'delete-cache':
      // No completion event needed: the store queue orders the following sweep/read after deletion.
      await store.deleteHostCache(hostKey).catch(() => undefined)
      return
    case 'record-update-failure':
      // The runner owns host/time; best-effort store failures must not affect the decision.
      await store.recordUpdateFailure({ ...effect.failure, hostId, at: runtime.now() })
      return
    case 'forget-update-failures':
      await store.forgetHostUpdateFailures(hostId)
      return
    case 'ack-commit-incident':
      store.ackCommitIncident(hostKey, effect.id)
      return
    case 'open-cache':
      send({ type: 'cache-read', flow, ...(await openCache(store, hostId)) })
      return
    case 'read-manifest': {
      const tag = effect.check === undefined ? { flow } : { check: effect.check }
      await readManifest(
        client,
        tag,
        send,
        (reply) => {
          context.manifest.current = { tag, opened: reply }
        },
        () => context.isCurrent(tag)
      )
      return
    }
    case 'download':
    case 'stage-update': {
      const tag = effect.kind === 'download' ? { flow } : { check: effect.check }
      const held = context.manifest.current
      // A check reads its own reply; a flow's reply that landed on a shown page still serves its stage.
      const opened =
        held !== null && (sameTag(held.tag, tag) || sameTag(held.tag, { flow }))
          ? held.opened
          : undefined
      // The reply has served its one download; a long-lived page should not keep its asset list.
      context.manifest.current = null
      const isCurrent = (): boolean => context.isCurrent(tag)
      await (effect.kind === 'download'
        ? download({ ...context, opened, isCurrent })
        : stageUpdate({
            ...context,
            check: effect.check,
            downloads: context.checkDownloads,
            opened,
            isCurrent
          }))
      return
    }
    case 'open-generation': {
      // A remount mints its own id below; only a first open adopts a page Home booted.
      const spare = await runtime.claimSpareSessionId(effect.directory)
      send({
        type: 'activated',
        flow,
        generationDirectory: effect.directory,
        sessionId: spare ?? runtime.mintSessionId(),
        buildId: effect.buildId,
        totalBytes: effect.totalBytes,
        elapsedMs: runtime.now() - context.startedAt
      })
      return
    }
    case 'remount': {
      const remount = (): void =>
        send({ type: 'remounted', flow, sessionId: runtime.mintSessionId() })
      // The dead document's deadlines are moot, so the remount can hold the one deadline slot.
      return effect.inForeground === true ? context.deadline.arm(0, remount) : remount()
    }
    case 'cancel-deadlines':
      context.deadline.cancel()
      return
    case 'await-page-ready':
      context.deadline.arm(PAGE_READY_DEADLINE_MS, () =>
        send({ type: 'page-ready-deadline', flow })
      )
      return
    case 'await-document-load':
      context.deadline.arm(DOCUMENT_LOAD_DEADLINE_MS, () =>
        send({ type: 'document-load-deadline', flow })
      )
  }
}
