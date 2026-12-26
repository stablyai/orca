import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { NativeChatDiffCard } from './NativeChatDiffCard'
import { editFilesFromPatchText } from '../../../../../../shared/native-chat/tools/native-chat-edit-patch-files'
import { editFilesFromToolPair } from '../../../../../../shared/native-chat/tools/native-chat-edit-normalize'

const snippet = editFilesFromToolPair({
  name: 'Edit',
  input: {
    file_path: '/repo/src/components/greeting.ts',
    old_string: [
      'export function greet(name: string): string {',
      '  // Plain greeting for now.',
      "  return 'Hello, ' + name",
      '}'
    ].join('\n'),
    new_string: [
      'export function greet(name: string, excited = false): string {',
      '  // Mark excitement with a bang.',
      "  return `Hello, ${name}${excited ? '!' : ''}`",
      '}'
    ].join('\n')
  },
  result: { output: 'The file was updated successfully.', isError: false }
})![0]!

const patch = editFilesFromPatchText(
  [
    '--- a/src/main/server.py',
    '+++ b/src/main/server.py',
    '@@ -12,6 +12,7 @@ import os',
    ' def start(port: int = 8080) -> None:',
    '-    host = "127.0.0.1"',
    '+    host = os.environ.get("HOST", "127.0.0.1")',
    '+    log.info("starting on %s:%d", host, port)',
    '     server = make_server(host, port)',
    '     server.serve_forever()',
    ' ',
    ' ',
    '@@ -40,3 +41,3 @@ def stop():',
    ' def stop() -> None:',
    '-    server.shutdown()',
    '+    server.shutdown(timeout=5)  # a long trailing comment that wraps inside a narrow chat column'
  ].join('\n'),
  'src/main/server.py'
)![0]!

function Cards(): React.JSX.Element {
  return (
    <div className="native-chat-appearance p-2">
      <NativeChatDiffCard file={snippet} initialOpen />
      <NativeChatDiffCard file={patch} initialOpen />
    </div>
  )
}

/** Waits until the shadow-rooted diffs carry token colors, so the shot shows the highlighted state. */
async function waitForHighlight(frame: HTMLElement): Promise<void> {
  const deadline = performance.now() + 5000
  while (performance.now() < deadline) {
    const hosts = [...frame.querySelectorAll('diffs-container')]
    if (
      hosts.length === 2 &&
      hosts.every((host) => host.shadowRoot?.querySelector('[data-line] span[style]'))
    ) {
      return
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error('The diff cards never highlighted')
}

export const highlighted = defineFixture({
  width: 520,
  render: () => <Cards />,
  interact: waitForHighlight
})

const bashFiles = editFilesFromToolPair({
  name: 'Bash',
  input: { command: 'sed -i ...' },
  result: {
    output: 'ok',
    editPatch: {
      hunks: [],
      files: [
        {
          filePath: '/repo/src/greeting.ts',
          hunks: [
            {
              oldStart: 1,
              oldLines: 1,
              newStart: 1,
              newLines: 2,
              lines: [
                '-export const greeting = "hello"',
                '+export const greeting = "hello"',
                '+export const excited = true'
              ]
            }
          ]
        },
        {
          filePath: '/repo/src/server.py',
          hunks: [
            {
              oldStart: 12,
              oldLines: 1,
              newStart: 12,
              newLines: 1,
              lines: ['-    host = "127.0.0.1"', '+    host = os.environ.get("HOST", "127.0.0.1")']
            }
          ]
        }
      ]
    }
  }
})!

function BashCards(): React.JSX.Element {
  return (
    <div className="native-chat-appearance p-2">
      {bashFiles.map((file) => (
        <NativeChatDiffCard key={file.path} file={file} initialOpen />
      ))}
    </div>
  )
}

export const bashMultiFile = defineFixture({
  width: 520,
  render: () => <BashCards />,
  interact: waitForHighlight
})
