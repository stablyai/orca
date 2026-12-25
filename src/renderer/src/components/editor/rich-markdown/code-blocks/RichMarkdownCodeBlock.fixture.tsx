import { defineFixture } from '../../../../component-fixtures/component-fixture'
import RichMarkdownEditor from '../instance/RichMarkdownEditor'

const FILE_PATH = '/fixture/project/docs/release-flow.md'
const MARKDOWN = `# Release flow

Every push to main builds and tests the app.

\`\`\`mermaid
flowchart LR
  push[Push to main] --> build[Build]
  build --> test[Run tests]
  test -->|pass| approve[Approval]
  test -->|fail| fix[Fix]
  fix --> push
  approve --> release[Release]
\`\`\`

A release needs one approval.
`

function Editor(): React.JSX.Element {
  return (
    <div className="flex h-[600px] flex-col bg-editor-surface">
      <RichMarkdownEditor
        fileId={FILE_PATH}
        viewStateId={FILE_PATH}
        content={MARKDOWN}
        filePath={FILE_PATH}
        worktreeId="fixture-worktree"
        scrollCacheKey="fixture"
        onContentChange={() => {}}
        onDirtyStateHint={() => {}}
        onSave={() => Promise.resolve(true)}
      />
    </div>
  )
}

async function waitForDiagram(frame: HTMLElement): Promise<void> {
  const deadline = Date.now() + 10_000
  // The hidden block only reserves the diagram's space.
  while (!frame.querySelector('.mermaid-block:not([aria-hidden]) > svg')) {
    if (Date.now() > deadline) {
      throw new Error('The Mermaid diagram did not render.')
    }
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

export const mermaidFolded = defineFixture({
  width: 860,
  render: () => <Editor />,
  interact: waitForDiagram
})

export const mermaidUnfolded = defineFixture({
  width: 860,
  render: () => <Editor />,
  interact: async (frame) => {
    await waitForDiagram(frame)
    frame
      .querySelector<HTMLButtonElement>('.rich-markdown-code-block-wrapper > [aria-expanded]')
      ?.click()
  }
})
