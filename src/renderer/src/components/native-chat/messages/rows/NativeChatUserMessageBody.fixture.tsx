// A launch prompt names its images by path: they draw as thumbnails, other files stay cards.
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { AGENT_SESSION_ATTACHMENTS_DIR_NAME } from '../../../../../../shared/agent-session/agent-session-attachments'
import { nativeChatAppearanceStyle } from '../../appearance/native-chat-appearance-style'
import { NativeChatUserBubble } from './NativeChatUserBubble'
import { NativeChatUserMessageBody } from './NativeChatUserMessageBody'

const STORE = `/tmp/fixture files/${AGENT_SESSION_ATTACHMENTS_DIR_NAME}/0b6f2c1e-1a2b-4c3d-8e9f-0a1b2c3d4e5f`

function picture(): string {
  const canvas = document.createElement('canvas')
  canvas.width = 640
  canvas.height = 400
  const context = canvas.getContext('2d')
  if (context) {
    context.fillStyle = '#2563eb'
    context.fillRect(0, 0, 640, 400)
  }
  return canvas.toDataURL('image/png').split(',')[1]
}

function message(markdown: string, readable = true, imagePart?: string) {
  return defineFixture({
    width: 640,
    setup: () => {
      window.api.fs.readFile = () =>
        readable
          ? Promise.resolve({
              content: picture(),
              isBinary: true,
              isImage: true,
              mimeType: 'image/png'
            })
          : Promise.reject(new Error('fixture: unreadable'))
    },
    render: () => (
      <div
        className="native-chat-appearance flex flex-col items-end bg-chat-canvas p-3"
        style={nativeChatAppearanceStyle({})}
      >
        <NativeChatUserBubble className="select-text">
          <NativeChatUserMessageBody
            messageId="fixture"
            markdown={markdown}
            prose={imagePart ? [{ type: 'image-ref', path: imagePart }] : undefined}
            structuredAttachments
            runtimeContext={{
              target: { kind: 'local' },
              worktreeId: 'fixture',
              worktreePath: '/fixture'
            }}
          />
        </NativeChatUserBubble>
      </div>
    ),
    interact: () => new Promise((resolve) => setTimeout(resolve, 500))
  })
}

const IMAGE = `@"${STORE}/orca-paste-1798330061077-7b4f7178-6c0f-46e5-8747-ce1b175f9e9c.png"`

export const images = message(
  `${IMAGE} new chat from @"${STORE}/dropdown.png" this dropdown doesn't use my settings`
)
export const imageAndFile = message(`Compare ${IMAGE} with @"${STORE}/notes.md"`)
export const imageOnly = message(IMAGE)
export const unreadable = message(`@"${STORE}/missing.png" what is this?`, false)
export const mixedSources = message(
  `@"${STORE}/dropdown.png" compare with ${IMAGE}`,
  true,
  `${STORE}/dropdown.png`
)
