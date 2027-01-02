// A window that closes with its removed workspace cannot show the notice of its unsaved text, so another window does.

import { currentWindowKey } from '@/lib/workspace/ownership/window-ownership-client'
import { isSameUnsavedText } from '@/lib/workspace/persistence/stranded-editor-drafts'
import { unsavedTextsOfWorkspaces } from '@/store/slices/worktrees/teardown/missing-workspace-unsaved-texts'
import {
  flushPurgedWorkspaceEdits,
  flushPurgedWorkspaceFrames,
  workspaceLabel,
  type ClosedUnsavedFile
} from '@/store/slices/worktrees/teardown/removed-workspace-unsaved-files'
import { useAppStore } from '@/store/index'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'

type TextOffer = {
  kind: 'offer'
  id: string
  windowKey: string
  files: readonly ClosedUnsavedFile[]
  workspaces: readonly string[]
}
type OfferShown = { kind: 'shown'; id: string }

const CHANNEL_NAME = 'orca:removed-window-texts'

// A stuck frame must leave time to hand over the other texts inside main's 1 s.
const FRAME_FLUSH_BUDGET_MS = 400

const loadNotice = () => import('@/lib/editor/unsaved-files/closed-unsaved-files-toast')

/** Resolves once `toWindowKey` shows the notice; main closes this window after a while in any case. */
export async function handOverRemovedTexts(
  workspaceKeys: readonly string[],
  toWindowKey: string
): Promise<void> {
  const targets = workspaceKeys.map((id) => ({ id }))
  await withTimeout(
    flushPurgedWorkspaceFrames(useAppStore.getState(), targets),
    FRAME_FLUSH_BUDGET_MS,
    undefined
  )
  // Awaited before reading: a notice this window was already about to show is listed then.
  const { offeredUnsavedFiles } = await loadNotice()
  flushPurgedWorkspaceEdits(useAppStore.getState(), targets)
  const state = useAppStore.getState()
  const offered = offeredUnsavedFiles()
  const open = unsavedTextsOfWorkspaces(state, new Set(workspaceKeys)).filter(
    (draft) => !offered.files.some((file) => file.draft && isSameUnsavedText(file.draft, draft))
  )
  const files = [
    ...offered.files,
    ...open.map((draft) => ({
      fileId: draft.filePath,
      filePath: draft.filePath,
      content: draft.dirtyDraftContent ?? '',
      draft
    }))
  ]
  if (files.length === 0) {
    return
  }
  const labels = [
    ...offered.workspaces,
    ...open.map((file) => workspaceLabel(state, file.worktreeId))
  ]
  const offer: TextOffer = {
    kind: 'offer',
    id: createNonSecureContextUuid(),
    windowKey: toWindowKey,
    files,
    workspaces: [...new Set(labels)]
  }
  const channel = new BroadcastChannel(CHANNEL_NAME)
  await new Promise<void>((resolve) => {
    channel.onmessage = ({ data }: MessageEvent<TextOffer | OfferShown>) => {
      if (data.kind === 'shown' && data.id === offer.id) {
        resolve()
      }
    }
    channel.postMessage(offer)
  })
  channel.close()
}

export function installRemovedWindowTextNotices(unsubs: (() => void)[]): void {
  const channel = new BroadcastChannel(CHANNEL_NAME)
  channel.onmessage = async ({ data }: MessageEvent<TextOffer | OfferShown>) => {
    if (data.kind !== 'offer' || data.windowKey !== currentWindowKey()) {
      return
    }
    const { showClosedUnsavedFilesToast } = await loadNotice()
    showClosedUnsavedFilesToast(data.files, data.workspaces, null)
    const shown: OfferShown = { kind: 'shown', id: data.id }
    channel.postMessage(shown)
  }
  unsubs.push(() => channel.close())
}
