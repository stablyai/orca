import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { holdBrowserAttachmentFiles } from '@/lib/files/drop/browser-attachment-files'
import { AGENT_SESSION_ATTACHMENT_MAX_BYTES } from '../../../../../../shared/agent-session/agent-session-attachments'
import { stageNativeChatDraftFile } from '../../drafts/native-chat-draft-attachment-staging'
import { NativeChatImageViewer } from '../images/NativeChatImageAttachments'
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
        stagedScope={SCOPE}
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
        stagedScope={SCOPE}
        target={REMOTE_TARGET}
        runtimeContext={REMOTE_CONTEXT}
        onClose={() => {}}
      />
    </div>
  )
})

export const clientReadFailedPreview = defineFixture({
  width: 960,
  setup: () => {
    stageNativeChatDraftFile(SCOPE, '/Users/demo/missing-notes.txt')
    Reflect.set(window, 'api', {
      fs: {
        stat: async () => {
          throw new Error('ENOENT')
        },
        readFileChunk: async () => {
          throw new Error('ENOENT')
        }
      },
      ui: { writeClipboardText: async () => {} }
    })
  },
  render: () => (
    <div className="h-[540px] w-full bg-chat-canvas">
      <NativeChatAttachmentPreview
        path="/Users/demo/missing-notes.txt"
        stagedScope={SCOPE}
        target={REMOTE_TARGET}
        runtimeContext={REMOTE_CONTEXT}
        onClose={() => {}}
      />
    </div>
  )
})

const PENDING_IMAGE_SVG = [
  '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400" viewBox="0 0 640 400">',
  '<rect width="640" height="400" rx="12" fill="#0f172a"/>',
  '<rect x="36" y="36" width="568" height="48" rx="8" fill="#1e293b"/>',
  '<rect x="56" y="54" width="180" height="12" rx="6" fill="#38bdf8"/>',
  '<rect x="36" y="108" width="272" height="256" rx="8" fill="#1e293b"/>',
  '<rect x="332" y="108" width="272" height="256" rx="8" fill="#1e293b"/>',
  '<rect x="56" y="132" width="200" height="14" rx="4" fill="#94a3b8"/>',
  '<rect x="56" y="160" width="160" height="10" rx="4" fill="#475569"/>',
  '<rect x="352" y="132" width="220" height="14" rx="4" fill="#94a3b8"/>',
  '<rect x="352" y="160" width="180" height="10" rx="4" fill="#475569"/>',
  '</svg>'
].join('')

let pendingImageToken = ''

export const pendingImagePreview = defineFixture({
  width: 960,
  setup: () => {
    const [token] = holdBrowserAttachmentFiles([
      new File([PENDING_IMAGE_SVG], 'screenshot.svg', { type: 'image/svg+xml' })
    ])
    pendingImageToken = token
    stageNativeChatDraftFile(SCOPE, token)
  },
  render: () => (
    <div className="h-[540px] w-full bg-chat-canvas">
      <NativeChatImageViewer
        blocks={[{ type: 'image-ref', path: pendingImageToken, alt: 'screenshot.png' }]}
        index={0}
        onIndexChange={() => {}}
        runtimeContext={REMOTE_CONTEXT}
        stagedScope={SCOPE}
      />
    </div>
  )
})
