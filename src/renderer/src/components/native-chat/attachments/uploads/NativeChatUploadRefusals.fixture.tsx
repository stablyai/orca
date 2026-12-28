import { useRef, useSyncExternalStore } from 'react'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { stageNativeChatDraftFile } from '@/store/native-chat/drafts/native-chat-draft-attachment-staging'
import {
  readNativeChatComposerDraft,
  subscribeToNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import {
  failedState,
  uploadResultFailureError
} from '@/store/native-chat/drafts/native-chat-staged-upload-failure'
import { setNativeChatStagedUploadState } from '@/store/native-chat/drafts/native-chat-staged-uploads'
import { NativeChatComposerNotices } from '../../composer/controls/NativeChatComposerNotices'
import { addIntakeRefusals, useUploadNotices } from './native-chat-upload-refusal-copy'

const session = { sessionId: 'fixture-chat', runtimeEnvironmentId: 'fixture-host' }

function Refusals({ scope }: { scope: string }) {
  const input = useRef(null)
  const draft = useSyncExternalStore(
    (listener) => subscribeToNativeChatComposerDraft(scope, listener),
    () => readNativeChatComposerDraft(scope).text
  )
  const { notices } = useUploadNotices(
    scope,
    draft,
    { imageAttachments: [], removeImageAttachment: () => {} },
    { notices: [] },
    input,
    session
  )
  return (
    <div className="native-chat-appearance p-4">
      <NativeChatComposerNotices notices={notices} />
      <p className="text-sm">{draft}</p>
    </div>
  )
}

/** Drops `refused` with one good file, whose reference has to stay in the draft. */
function mixedDrop(name: string, refused: Record<string, string>) {
  const scope = `fixture:upload-refusals:${name}`
  return defineFixture({
    width: 720,
    setup: () => {
      const paths = ['/drop/notes.md', ...Object.keys(refused).map((file) => `/drop/${file}`)]
      paths.forEach((path) => stageNativeChatDraftFile(scope, path))
      updateNativeChatComposerDraft(
        scope,
        { text: paths.map((path) => `@${path} `).join('') },
        'immediate'
      )
      const owner = {
        kind: 'runtime-session' as const,
        environmentId: session.runtimeEnvironmentId,
        pairingRevision: 1,
        sessionId: session.sessionId
      }
      for (const [file, reason] of Object.entries(refused)) {
        const sourcePath = `/drop/${file}`
        const error = uploadResultFailureError(
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: one case is a reason this version doesn't know.
          { uploaded: [], skipped: [{ sourcePath, reason: reason as 'folder' }], failed: [] },
          sourcePath
        )
        setNativeChatStagedUploadState(sourcePath, failedState(error.message, scope, owner, error))
      }
    },
    render: () => <Refusals scope={scope} />
  })
}

export const folder = mixedDrop('folder', { reports: 'folder' })
export const linkAndSpecialFile = mixedDrop('link', {
  'latest-report': 'symlink',
  'build.sock': 'unsupported'
})
export const unknownReason = mixedDrop('unknown', { archive: 'added-later' })

const OFFLINE_SCOPE = 'fixture:upload-refusals:wsl-offline'
export const wslOffline = defineFixture({
  width: 720,
  setup: () =>
    addIntakeRefusals(OFFLINE_SCOPE, [
      { kind: 'wsl-offline', name: 'screenshot.png', distro: 'Ubuntu' }
    ]),
  render: () => <Refusals scope={OFFLINE_SCOPE} />
})
