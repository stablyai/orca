// Players a reply draws for audio and video files: ready, missing, too large and unplayable.
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { NativeChatMarkdown } from '../../markdown/NativeChatMarkdown'
import { NativeChatMarkdownImageOwnerContext } from '../images/native-chat-markdown-image-owner'

const CLIP =
  'data:video/webm;base64,GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAJqEU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHYTbuMU6uEElTDZ1OsggE1TbuMU6uEHFO7a1OsggJU7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmsirXsYMPQkBNgI1MYXZmNjMuMTYuMTAwV0GNTGF2ZjYzLjE2LjEwMESJiECPQAAAAAAAFlSua9iuAQAAAAAAAE/XgQFzxYjcJF7Zt7dtCZyBACK1nIN1bmSIgQCGhVZfVlA5g4EBI+ODhAvrwgDgkbCCAUC6gbSagQJVsIRVuYEBVe6BAOwBAAAAAAAAAgAAElTDZ0CAc3OgY8CAZ8iaRaOHRU5DT0RFUkSHjUxhdmY2My4xNi4xMDBzc9pjwItjxYjcJF7Zt7dtCWfIpUWjh0VOQ09ERVJEh5hMYXZjNjMuMjQuMTAwIGxpYnZweC12cDlnyKFFo4hEVVJBVElPTkSHkzAwOjAwOjAxLjAwMDAwMDAwMAAfQ7Z1QJPngQCjroEAAICCSYNCABPwCzYAOCQcGU4AADBgAABnP/dY////EAf//+Fw6ipRm6ojAGijloEAyACGAECSHABeAAADIAAAWjUXrhCjloEBkACGAECSHABdAAADIAAAWjUXrhCjloECWACGAECSHABeAAADIAAAWjUXrhCjloEDIACGAECSHABbwAADIAAAWjUXrhAcU7trkbuPs4EAt4r3gQHxggG78IED'

/** Two seconds of 8-bit mono WAV that swells and fades. */
function toneUrl(): string {
  const samples = 16_000
  const view = new DataView(new ArrayBuffer(44 + samples))
  const text = (at: number, value: string): void =>
    [...value].forEach((char, index) => view.setUint8(at + index, char.charCodeAt(0)))
  text(0, 'RIFF')
  view.setUint32(4, 36 + samples, true)
  text(8, 'WAVEfmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, 8000, true)
  view.setUint32(28, 8000, true)
  view.setUint16(32, 1, true)
  view.setUint16(34, 8, true)
  text(36, 'data')
  view.setUint32(40, samples, true)
  for (let at = 0; at < samples; at += 1) {
    const swell = Math.abs(Math.sin(at / 1900) * Math.cos(at / 610))
    view.setUint8(44 + at, 128 + Math.round(120 * swell * Math.sin(at / 3)))
  }
  return URL.createObjectURL(new Blob([view.buffer], { type: 'audio/wav' }))
}

const OWNER = {
  fileLinkContext: {
    worktreeId: 'fixture',
    worktreePath: '/fixture',
    runtimeEnvironmentId: null,
    sourceGroupId: null,
    connectionId: null
  },
  runtimeContext: {
    target: { kind: 'local' as const },
    worktreeId: 'fixture',
    worktreePath: '/fixture'
  },
  isVisible: true
}

const CONTENT = `The checkout flow now works end to end. Here is [the recording](/fixture/demo.webm).

[Voice note](/fixture/voice.mp3)

[Missing clip](/fixture/missing.mp4)

[Long recording](/fixture/large.mp4)

[Odd format](/fixture/broken.mp4)`

async function settled(): Promise<void> {
  const deadline = performance.now() + 5000
  while (document.querySelectorAll('[role=status]').length < 3 && performance.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  const audio = document.querySelector('audio')
  if (audio) {
    audio.currentTime = 0.8
  }
  await new Promise((resolve) => setTimeout(resolve, 400))
}

function players(width: number) {
  return defineFixture({
    width,
    setup: () => {
      window.api.fs.stat = async ({ filePath }) => {
        if (filePath.includes('missing')) {
          throw new Error('ENOENT: no such file or directory')
        }
        return { size: filePath.includes('large') ? 2 ** 30 : 1000, isDirectory: false, mtime: 0 }
      }
      window.api.fs.readFile = async ({ filePath }) => ({
        content: '',
        isBinary: true,
        mediaUrl: filePath.includes('voice')
          ? toneUrl()
          : filePath.includes('broken')
            ? 'data:video/mp4;base64,AAAA'
            : CLIP
      })
    },
    render: () => (
      <NativeChatMarkdownImageOwnerContext value={OWNER}>
        <div className="p-4">
          <NativeChatMarkdown content={CONTENT} variant="document" />
        </div>
      </NativeChatMarkdownImageOwnerContext>
    ),
    interact: settled
  })
}

export const states360 = players(360)
export const states720 = players(720)
