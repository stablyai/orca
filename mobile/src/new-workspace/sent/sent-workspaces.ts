import { useEffect, useSyncExternalStore } from 'react'
import type { ExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import { workspaceExecutionHostsMatch } from '../../navigation/route-param-reader'
import { MOTION_ROLES } from '../../components/motion/motion-roles'
import { translate } from '../../i18n/mobile-i18n'
import { newerHostFeature } from '../creation/create-error-words'
import { createWorkspaceErrorMessage } from '../creation/runtime/new-workspace-create-copy'
import type { LauncherSend } from '../launcher/launcher-sent-drafts'

/** Where a sent create is going, as the launcher named it. */
export type SentPlace = {
  project: string
  executionHost?: ExecutionHostId
  /** Named when there are several. */
  computer?: string
  /** What was typed; empty for a workspace with no task. */
  task?: string
  /** A chat started in a workspace that was already there, or with a bot. */
  thread?: true
  /** That workspace's name. */
  workspace?: string
}

type CreatedWorkspace = {
  worktreeId: string
  name: string
  warning?: string
  /** Where a thread opens. */
  paneKey?: string
  expectedPeerFingerprint?: string
}

export type SentWorkspace = SentPlace & {
  id: number
  hostId: string
  /** On its way out. */
  leaving?: true
  /** Changed with no tray in view, so the screen in view still has to say so. */
  news?: true
  state:
    | { kind: 'creating' }
    | ({ kind: 'ready' } & CreatedWorkspace)
    | {
        kind: 'failed'
        /** Empty when nothing more is known. */ message: string
        uncertain: boolean
      }
}

/** As many as an app page is told of; each update sends them all again. */
export const MAX_SENT_ON_PAGE = 20

export type WorkspaceSendResult = (
  | { created: CreatedWorkspace; restore?: 'prompt' }
  | { failed: string; uncertain: boolean }
) & { spentStartId?: string }

export type WorkspaceSend = {
  /** Resolves once a relaunch would know that the computer was asked. */
  ask: () => Promise<void>
  finish: (result: WorkspaceSendResult) => Promise<void>
}

// In memory: a create cut off with its app comes back as a draft instead.
let sent: readonly SentWorkspace[] = []
let lastId = 0
const listeners = new Set<() => void>()

function update(next: readonly SentWorkspace[]): void {
  sent = next
  listeners.forEach((listener) => listener())
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

let traysInView = 0
const newsUnlessSeen = (): Pick<SentWorkspace, 'news'> => (traysInView > 0 ? {} : { news: true })

/** Shown on the screen in view, or by a tray. */
export function markSentWorkspacesSeen(ids: readonly number[]): void {
  if (sent.some((entry) => entry.news && ids.includes(entry.id))) {
    update(
      sent.map((entry) =>
        entry.news && ids.includes(entry.id) ? { ...entry, news: undefined } : entry
      )
    )
  }
}

/** While a tray is in view it says everything, so nothing else has to. */
export function useSentTrayInView(inView: boolean): void {
  useEffect(() => {
    if (!inView) {
      return undefined
    }
    traysInView += 1
    markSentWorkspacesSeen(sent.map(({ id }) => id))
    return () => {
      traysInView -= 1
    }
  }, [inView])
}

export const useSentWorkspaces = () => useSyncExternalStore(subscribe, () => sent)

// Checked as it happens: the app's language can change while it shows.
const failureDetail = (message: string) =>
  message === createWorkspaceErrorMessage(null) ? '' : message

/** Shows a create that outlives its launcher until it is opened or dismissed. */
export function trackSentWorkspace(
  hostId: string,
  place: SentPlace,
  draft: LauncherSend | undefined
): WorkspaceSend {
  const id = ++lastId
  update([...sent, { ...place, id, hostId, state: { kind: 'creating' }, ...newsUnlessSeen() }])
  return {
    ask: async () => draft?.ask(),
    finish: async (result) => {
      const state: SentWorkspace['state'] =
        'failed' in result
          ? { kind: 'failed', message: failureDetail(result.failed), uncertain: result.uncertain }
          : { kind: 'ready', ...result.created }
      update(
        sent.map((entry) => (entry.id === id ? { ...entry, state, ...newsUnlessSeen() } : entry))
      )
      await draft?.finish(draftResult(result, place))
    }
  }
}

/** The launcher says only why a text is back in it. */
export function draftResult(
  result: WorkspaceSendResult,
  { workspace }: SentPlace
): Parameters<LauncherSend['finish']>[0] {
  const { spentStartId } = result
  if ('failed' in result) {
    return {
      spentStartId,
      restore: 'all',
      // A line per send, though Git says it in several.
      notice: result.failed.replace(/\s*\n\s*/g, ' '),
      // The update notice is known by its code alone.
      from: newerHostFeature(result.failed, translate) === null ? workspace : undefined
    }
  }
  const { created, restore } = result
  return restore
    ? { spentStartId, restore, notice: created.warning && `${created.name}: ${created.warning}` }
    : { spentStartId }
}

function dismiss(gone: (entry: SentWorkspace) => boolean): void {
  if (!sent.some((entry) => !entry.leaving && gone(entry))) {
    return
  }
  const ids = new Set(sent.filter(gone).map(({ id }) => id))
  update(sent.map((entry) => (ids.has(entry.id) ? { ...entry, leaving: true } : entry)))
  setTimeout(
    () => update(sent.filter((entry) => !ids.has(entry.id))),
    MOTION_ROLES.toastOut.opacityMs
  )
}

export const dismissSentWorkspace = (id: number) => dismiss((entry) => entry.id === id)

/** The launcher is showing these failures itself. */
export function dismissFailedSends(hostId: string | undefined): void {
  dismiss((entry) => entry.hostId === hostId && entry.state.kind === 'failed')
}

export function dismissOpenedWorkspace(
  hostId: string,
  worktreeId: string,
  executionHost: string
): void {
  dismiss(
    (entry) =>
      entry.hostId === hostId &&
      workspaceExecutionHostsMatch(entry.executionHost, executionHost) &&
      entry.state.kind === 'ready' &&
      entry.state.worktreeId === worktreeId
  )
}
