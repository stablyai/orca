import '@/lib/editor/monaco/monaco-setup'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { useDocumentDarkTheme } from '@/hooks/theme/use-document-dark-theme'
import { resolveEditorTypography } from '../../../../../../shared/editor/editor-typography'
import type { GitDiffResult } from '../../../../../../shared/git/diff/git-diff-compare-types'
import { DiffSectionBody } from './DiffSectionBody'
import { DiffSectionHeader } from './DiffSectionHeader'

// Results captured by public getDiff on real temporary Git repositories before/after the backend fixes.
const submoduleBefore: Record<string, GitDiffResult> = {
  'deleted.txt': {
    kind: 'text',
    originalContent: 'delete baseline\n',
    modifiedContent: 'delete baseline\n',
    originalIsBinary: false,
    modifiedIsBinary: false
  },
  'range.txt': {
    kind: 'text',
    originalContent: 'range A\n',
    modifiedContent: 'range B\n',
    originalIsBinary: false,
    modifiedIsBinary: false
  },
  'working.txt': {
    kind: 'text',
    originalContent: 'working baseline\n',
    modifiedContent: 'working baseline\n',
    originalIsBinary: false,
    modifiedIsBinary: false
  },
  'new.txt': {
    kind: 'text',
    originalContent: '',
    modifiedContent: '',
    originalIsBinary: false,
    modifiedIsBinary: false
  }
}
const submoduleAfter: Record<string, GitDiffResult> = {
  'range.txt': {
    kind: 'text',
    originalContent: 'range A\n',
    modifiedContent: 'range local edit\n',
    originalIsBinary: false,
    modifiedIsBinary: false
  },
  'deleted.txt': {
    kind: 'text',
    originalContent: 'delete baseline\n',
    modifiedContent: '',
    originalIsBinary: false,
    modifiedIsBinary: false
  },
  'working.txt': {
    kind: 'text',
    originalContent: 'working baseline\n',
    modifiedContent: 'working local edit\n',
    originalIsBinary: false,
    modifiedIsBinary: false
  },
  'new.txt': {
    kind: 'text',
    originalContent: '',
    modifiedContent: 'new local file\n',
    originalIsBinary: false,
    modifiedIsBinary: false
  }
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
        added={1}
        removed={1}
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
function Submodule({
  results,
  phase
}: {
  results: Record<string, GitDiffResult>
  phase: string
}): React.JSX.Element {
  return (
    <div>
      {['range.txt'].map((path) => (
        <FileDiff key={path} path={`vendor/${path}`} result={results[path]!} phase={phase} />
      ))}
    </div>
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
  render: () => <Submodule results={submoduleBefore} phase="submodule-before" />,
  interact: waitForEditors
})
export const afterFix = defineFixture({
  width: 1000,
  render: () => <Submodule results={submoduleAfter} phase="submodule-after" />,
  interact: waitForEditors
})
