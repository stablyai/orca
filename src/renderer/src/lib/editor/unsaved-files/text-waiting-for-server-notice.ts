import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { basename } from '@/lib/path'
import { isAutomaticWorkspaceOpen } from '@/lib/workspace/activation/automatic-workspace-open'
import { onWorkspaceActivation } from '@/lib/workspace/activation/workspace-activation-signal'
import { subscribeWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import {
  EXECUTION_HOST_LABEL_FIELDS,
  selectExecutionHostDisplayLabel
} from '@/runtime/hosts/display/execution-host-display-label'
import { subscribeSharedBotHosts } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { useAppStore } from '@/store/index'
import type { ClosedUnsavedFile } from '@/store/slices/worktrees/teardown/removed-workspace-unsaved-files'
import type { AppState } from '@/store/types'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { getRepoIdFromWorktreeId } from '../../../../../shared/worktree/id'
import { reopenClosedUnsavedFiles } from './closed-unsaved-files-toast'
import { reopenFromNotice } from './reopen-from-notice'
import { isReopened } from './reopened-text-report'
import { isServerOff, reopenPlaces, serverDraftWaitsFor } from './stranded-draft-workspace'
import { listUnsavedFileNames } from './unsaved-file-name-list'

type WaitingTexts = {
  repoId: string
  environmentId: string
  files: (ClosedUnsavedFile & Required<Pick<ClosedUnsavedFile, 'draft'>>)[]
}
type ShownNotice = { look: string; opening: boolean }

/** By project and server. */
const shown = new Map<string, ShownNotice>()
/** Closed by the user, so not shown again in this run. */
const closed = new Set<string>()
/** The project the user opened last, until its texts are offered or none waits. */
let openedRepoId: string | null = null

/** A stopped distro is a normal state: its texts are mentioned only when the user opens their project. */
export function offerTextsWaitingForServers(): void {
  onWorkspaceActivation((workspaceKey) => {
    if (workspaceKey && !isAutomaticWorkspaceOpen()) {
      openedRepoId = getRepoIdFromWorktreeId(workspaceKey)
      refreshNotices()
    }
  })
  subscribeAppStoreKeys(
    [
      ...EXECUTION_HOST_LABEL_FIELDS,
      'strandedEditorDrafts',
      'activeWorktreeId',
      'activeWorkspaceExecutionHostId',
      'wslHostStatuses',
      'runtimeEnvironmentCatalogHydrated',
      'runtimeEnvironmentCatalogSettled',
      'removedRuntimeEnvironmentIds',
      'repos',
      'worktreesByRepo',
      'folderWorkspaces',
      'sshConnectionStates'
    ],
    refreshNotices
  )
  subscribeWindowOwnershipSnapshot(refreshNotices)
  subscribeSharedBotHosts(refreshNotices)
}

function refreshNotices(): void {
  if (openedRepoId === null && shown.size === 0) {
    return
  }
  const state = useAppStore.getState()
  const waiting = waitingTexts(state)
  for (const [key, { opening }] of shown) {
    if (!opening && !waiting.has(key)) {
      shown.delete(key)
      toast.dismiss(toastIdOf(key))
    }
  }
  let mayOfferLater = false
  for (const [key, texts] of waiting) {
    if (shown.has(key)) {
      showNotice(state, key, texts)
    } else if (texts.repoId === openedRepoId && !closed.has(key)) {
      if (isServerOff(state, texts.environmentId)) {
        showNotice(state, key, texts)
      } else {
        mayOfferLater = true
      }
    }
  }
  if (!mayOfferLater) {
    openedRepoId = null
  }
}

function waitingTexts(state: AppState): Map<string, WaitingTexts> {
  const waiting = new Map<string, WaitingTexts>()
  for (const [worktreeId, drafts] of Object.entries(state.strandedEditorDrafts)) {
    for (const draft of drafts) {
      const content = draft.dirtyDraftContent
      const environmentId =
        content === undefined || isReopened(draft)
          ? null
          : serverDraftWaitsFor(state, worktreeId, draft)
      if (content === undefined || !environmentId) {
        continue
      }
      const repoId = getRepoIdFromWorktreeId(worktreeId)
      const key = `${environmentId}\0${repoId}`
      const texts = waiting.get(key) ?? { repoId, environmentId, files: [] }
      const { filePath } = draft
      texts.files.push({ fileId: `${worktreeId}:${filePath}`, filePath, content, draft })
      waiting.set(key, texts)
    }
  }
  return waiting
}

const toastIdOf = (key: string): string => `text-waiting-for-server:${key}`

function projectName(state: AppState, { repoId, files }: WaitingTexts): string {
  const [{ draft }] = files
  return (
    state.repos.find(({ id }) => id === repoId)?.displayName ||
    state.getKnownWorktreeById(draft.worktreeId)?.displayName ||
    basename(draft.worktreeId)
  )
}

function showNotice(state: AppState, key: string, texts: WaitingTexts): void {
  const previous = shown.get(key)
  if (previous?.opening) {
    return
  }
  const host = selectExecutionHostDisplayLabel(state, toRuntimeExecutionHostId(texts.environmentId))
  const title = translate(
    'editor.recoveredText.waitingTitle',
    'Unsaved text from {{project}} is waiting for {{host}}',
    { project: projectName(state, texts), host }
  )
  const names = listUnsavedFileNames(texts.files.map(({ filePath }) => basename(filePath)))
  const promise = translate(
    'editor.recoveredText.opensWhenBack',
    'It opens by itself once {{host}} is back.',
    { host }
  )
  const canOpenHere = texts.files.every(({ draft }) => reopenPlaces(state, draft).length > 0)
  const look = JSON.stringify([title, names, promise, canOpenHere])
  if (previous?.look === look) {
    return
  }
  shown.set(key, { look, opening: false })
  toast.warning(title, {
    id: toastIdOf(key),
    duration: Number.POSITIVE_INFINITY,
    description: `${names}\n${promise}`,
    classNames: { description: 'whitespace-pre-line' },
    action: canOpenHere
      ? {
          label: translate('editor.recoveredText.openHere', 'Open here'),
          onClick: (event) => {
            event.preventDefault()
            void openHere(key)
          }
        }
      : undefined,
    onDismiss: () => {
      if (shown.delete(key)) {
        closed.add(key)
      }
    }
  })
}

async function openHere(key: string): Promise<void> {
  const notice = shown.get(key)
  const texts = waitingTexts(useAppStore.getState()).get(key)
  if (!notice || notice.opening || !texts) {
    return
  }
  notice.opening = true
  await reopenFromNotice(texts.files, reopenClosedUnsavedFiles, () =>
    translate(
      'editor.recoveredText.openHereFailed',
      "Some files couldn't be opened here. The text is still kept."
    )
  )
  notice.opening = false
  refreshNotices()
}
