import '@/lib/editor/monaco/monaco-setup'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { useDocumentDarkTheme } from '@/hooks/theme/use-document-dark-theme'
import { resolveEditorTypography } from '../../../../../../shared/editor/editor-typography'
import type { GitDiffResult } from '../../../../../../shared/git/diff/git-diff-compare-types'
import { DiffSectionBody } from './DiffSectionBody'
import { DiffSectionHeader } from './DiffSectionHeader'

// Results captured by public getDiff before and after activating a real Git textconv driver.
const textconvBefore: GitDiffResult = {
  kind: 'binary',
  originalContent: '',
  modifiedContent: '',
  originalIsBinary: true,
  modifiedIsBinary: true
}
const textconvAfter: GitDiffResult = {
  kind: 'text',
  originalContent: '{"version":1}\n',
  modifiedContent: '{"version":2}\n',
  originalIsBinary: false,
  modifiedIsBinary: false
}
const typography = resolveEditorTypography(undefined, 0, 'diff')
const noop = () => {}
function FileDiff({
  path,
  result,
  phase,
  height = 145
}: {
  path: string
  result: GitDiffResult
  phase: string
  height?: number
}): React.JSX.Element {
  const isDark = useDocumentDarkTheme()
  return (
    <section data-proof-file className="overflow-hidden border-b border-border bg-background">
      <DiffSectionHeader
        path={path}
        dirty={false}
        collapsed={false}
        added={result.kind === 'text' ? 1 : 0}
        removed={result.kind === 'text' ? 1 : 0}
        onToggle={noop}
        onOpenSection={noop}
        openSectionTitle="Open in editor"
      />
      <DiffSectionBody
        section={{
          key: `${phase}:${path}`,
          path,
          status: 'M',
          originalContent: result.originalContent,
          modifiedContent: result.modifiedContent,
          collapsed: false,
          loading: false,
          dirty: false,
          diffResult: result,
          largeDiffRenderLimit: null
        }}
        index={0}
        sectionBodyHeight={height}
        useIntrinsicImageHeight={false}
        isBranchMode={false}
        sideBySide
        isDark={isDark}
        language="plaintext"
        modelPathBase={`proof:${phase}:${path}`}
        isEditable={false}
        typography={typography}
        onRetrySection={noop}
        onLoadDeferredSection={noop}
        onSaveLimitedDiff={noop}
        onMount={noop}
      />
    </section>
  )
}
async function waitForEditors(frame: HTMLElement): Promise<void> {
  const expected = frame.querySelectorAll('[data-proof-file]').length
  if (frame.textContent?.includes('Binary file changed')) {
    return
  }
  for (let attempt = 0; attempt < 200; attempt++) {
    if (frame.querySelectorAll('.monaco-diff-editor .view-lines').length >= expected * 2) {
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
      return
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error('Production Monaco diff editors did not render')
}
export const beforeFix = defineFixture({
  width: 1000,
  render: () => (
    <FileDiff path="first.json.gz" result={textconvBefore} phase="textconv-before" height={250} />
  ),
  interact: waitForEditors
})
export const afterFix = defineFixture({
  width: 1000,
  render: () => (
    <FileDiff path="first.json.gz" result={textconvAfter} phase="textconv-after" height={250} />
  ),
  interact: waitForEditors
})
