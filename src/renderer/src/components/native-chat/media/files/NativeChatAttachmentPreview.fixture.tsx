import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { AGENT_SESSION_ATTACHMENT_MAX_BYTES } from '../../../../../../shared/agent-session/agent-session-attachments'
import { stageNativeChatDraftFile } from '../../drafts/native-chat-draft-attachment-staging'
import { NativeChatAttachmentPreview } from './NativeChatAttachmentPreview'

const SCOPE = 'agent-session:fixture-client-preview'
const REMOTE_TARGET = { kind: 'environment' as const, environmentId: 'env-demo-server' }
const REMOTE_CONTEXT = {
  target: REMOTE_TARGET,
  worktreeId: 'wt-demo',
  worktreePath: '/srv/demo-repo'
}

const SAMPLE_TEXT = [
  '# Pending client-local file preview',
  '',
  'Attached from this computer while paired to demo-server.',
  'Header actions: Copy, Save, Close (no remote workspace menu).'
].join('\n')

function setupClientFile(path: string, size: number, content = SAMPLE_TEXT): void {
  stageNativeChatDraftFile(SCOPE, path)
  Reflect.set(window.api.fs, 'stat', async () => ({
    isDirectory: false,
    size,
    mtime: 1_700_000_000_000
  }))
  Reflect.set(
    window.api.fs,
    'readFileChunk',
    async ({ offset, length }: { offset: number; length: number }) => {
      const slice = content.slice(offset, offset + length)
      return {
        contentBase64: btoa(slice),
        bytesRead: slice.length,
        eof: offset + slice.length >= size
      }
    }
  )
}

export const clientTextPreview = defineFixture({
  width: 960,
  setup: () => setupClientFile('/Users/demo/notes.md', SAMPLE_TEXT.length),
  render: () => (
    <div className="h-[540px] w-full bg-chat-canvas">
      <NativeChatAttachmentPreview
        path="/Users/demo/notes.md"
        stagedSource={{ scope: SCOPE, path: '/Users/demo/notes.md' }}
        target={REMOTE_TARGET}
        runtimeContext={REMOTE_CONTEXT}
        onClose={() => {}}
      />
    </div>
  )
})

export const clientOverBudgetPreview = defineFixture({
  width: 960,
  setup: () =>
    setupClientFile('/Users/demo/demo-recording.mov', AGENT_SESSION_ATTACHMENT_MAX_BYTES + 1, ''),
  render: () => (
    <div className="h-[540px] w-full bg-chat-canvas">
      <NativeChatAttachmentPreview
        path="/Users/demo/demo-recording.mov"
        stagedSource={{ scope: SCOPE, path: '/Users/demo/demo-recording.mov' }}
        target={REMOTE_TARGET}
        runtimeContext={REMOTE_CONTEXT}
        onClose={() => {}}
      />
    </div>
  )
})
