import { defineFixture } from '../../component-fixtures/component-fixture'
import type { GitBlameCommit } from '../../../../shared/git/blame/git-blame-types'
import { publishFocusedLineBlame } from '../editor/blame/git-blame-line-store'
import { GitBlameStatusSegment } from './GitBlameStatusSegment'
import { TooltipProvider } from '../ui/tooltip'

// Captured from the same real Git repository before/after ignore-revisions cache revalidation.
const before: GitBlameCommit = {
  oid: '506d1543ed2514115a99e86039d7d7b66df699da',
  author: 'Formatter',
  authorEmail: 'formatter@example.invalid',
  authorTime: 1780315200000,
  summary: 'format values'
}
const after: GitBlameCommit = {
  oid: 'ff0f3d4c5ed2d530b53881d13db459e03d6117bf',
  author: 'Original',
  authorEmail: 'original@example.invalid',
  authorTime: 1780315200000,
  summary: 'implement values'
}

function fixture(commit: GitBlameCommit) {
  return defineFixture({
    width: 400,
    store: { activeTabType: 'editor', activeFileId: 'blame-proof-code' },
    setup: () => {
      publishFocusedLineBlame({
        ownerId: 'blame-proof-editor',
        fileId: 'blame-proof-code',
        line: { kind: 'commit', commit },
        stale: false,
        released: false,
        git: null
      })
    },
    render: () => (
      <TooltipProvider>
        <div className="flex h-12 items-center bg-background px-3">
          <GitBlameStatusSegment />
        </div>
      </TooltipProvider>
    )
  })
}

export const beforeFix = fixture(before)
export const afterFix = fixture(after)
