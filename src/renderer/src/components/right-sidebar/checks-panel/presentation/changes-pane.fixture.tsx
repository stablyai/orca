import {
  defineFixture,
  type ComponentFixture
} from '../../../../component-fixtures/component-fixture'
import { gitHubPRFileToBranchEntry } from '@/components/github/pr-file-diff-mapping'
import type { GitHubPRFile } from '#shared/github/pull-requests/pull-request-types'
import { ChangesPane } from './changes-pane'

// The fixture frame pads its content, so this adds to the sidebar width under review.
const FRAME_PADDING = 32
const PRESENTATION = 'src/renderer/src/components/right-sidebar/checks-panel/presentation'
const FOLDERS = [
  PRESENTATION,
  'src/renderer/src/components/right-sidebar/hosted-review/provider-actions',
  'src/shared/source-control/review-comments',
  'tests/e2e/pull-request-page'
]
const SUBJECTS = ['pull-request', 'review', 'checks', 'reviewer', 'comment', 'hosted-review']
const PARTS = ['sidebar-header', 'properties', 'activity-section', 'picker', 'details']

const file = (
  path: string,
  status: GitHubPRFile['status'],
  additions: number,
  deletions: number,
  rest: Partial<GitHubPRFile> = {}
): GitHubPRFile => ({ path, status, additions, deletions, isBinary: false, ...rest })

const FEW = [
  file(`${PRESENTATION}/checks-details-5.tsx`, 'modified', 27, 18, { viewerViewedState: 'VIEWED' }),
  file(`${PRESENTATION}/checks-panel-triage-strip.tsx`, 'removed', 0, 412),
  file(`${PRESENTATION}/pull-request-sidebar-header.tsx`, 'added', 1204, 0),
  file(`${PRESENTATION}/review-header-title.tsx`, 'renamed', 12, 9, {
    oldPath: `${PRESENTATION}/checks-panel-title.tsx`
  }),
  file('tests/e2e/pull-request-page/checks-picker.test.ts', 'modified', 88, 17),
  file('docs/pull-request-sidebar.png', 'added', 0, 0, { isBinary: true }),
  file('README.md', 'modified', 3, 1)
]
const MANY = Array.from({ length: 188 }, (_, index) =>
  file(
    `${FOLDERS[index % FOLDERS.length]}/${SUBJECTS[index % SUBJECTS.length]}-${PARTS[index % PARTS.length]}-${index}.tsx`,
    index % 9 === 4 ? 'added' : index % 13 === 6 ? 'removed' : 'modified',
    index % 13 === 6 ? 0 : 12 + ((index * 37) % 180),
    index % 9 === 4 ? 0 : 3 + ((index * 7) % 40)
  )
)

type State = Partial<React.ComponentProps<typeof ChangesPane>>
type Interact = ComponentFixture['interact']

const at = (width: number, state: State = {}, interact?: Interact): ComponentFixture =>
  defineFixture({
    width: width + FRAME_PADDING,
    interact,
    render: () => (
      <div className="h-[560px] bg-sidebar">
        <ChangesPane
          reviewKey="fixture"
          files={FEW}
          onRetry={() => {}}
          target={{
            worktreeId: 'fixture-worktree',
            worktreePath: '/fixture',
            branchCompare: null,
            pullRequest: null
          }}
          onViewedChange={() => Promise.resolve(true)}
          renderFileBody={() => <div className="h-12 bg-background" />}
          {...state}
        />
      </div>
    )
  })

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 400))
const press =
  (selector: string): Interact =>
  async (frame) => {
    frame.querySelector<HTMLElement>(selector)?.click()
    await settle()
  }
const openMenu = press('[aria-haspopup="dialog"]')
const foldAll = press('[aria-label="Collapse all"]')

const GITLAB = { files: FEW.map(gitHubPRFileToBranchEntry), onViewedChange: undefined }
const MANY_FILES = { files: MANY }
const EMPTY = { files: [] }
const LOADING = { files: null }
const FAILED = { files: null, error: 'GitHub rate limit reached. Try again in 12 minutes.' }

export const github220 = at(220)
export const github260 = at(260)
export const github350 = at(350)
export const github420 = at(420)
export const github800 = at(800)
export const gitlab220 = at(220, GITLAB)
export const gitlab260 = at(260, GITLAB)
export const gitlab350 = at(350, GITLAB)
export const gitlab420 = at(420, GITLAB)
export const gitlab800 = at(800, GITLAB)
export const folded220 = at(220, MANY_FILES, foldAll)
export const folded260 = at(260, MANY_FILES, foldAll)
export const folded350 = at(350, MANY_FILES, foldAll)
export const folded420 = at(420, MANY_FILES, foldAll)
export const folded800 = at(800, MANY_FILES, foldAll)
export const menu220 = at(220, MANY_FILES, openMenu)
export const menu260 = at(260, MANY_FILES, openMenu)
export const menu350 = at(350, MANY_FILES, openMenu)
export const menu420 = at(420, MANY_FILES, openMenu)
export const menu800 = at(800, MANY_FILES, openMenu)
export const empty220 = at(220, EMPTY)
export const empty260 = at(260, EMPTY)
export const empty350 = at(350, EMPTY)
export const empty420 = at(420, EMPTY)
export const empty800 = at(800, EMPTY)
export const loading220 = at(220, LOADING)
export const loading260 = at(260, LOADING)
export const loading350 = at(350, LOADING)
export const loading420 = at(420, LOADING)
export const loading800 = at(800, LOADING)
export const failed220 = at(220, FAILED)
export const failed260 = at(260, FAILED)
export const failed350 = at(350, FAILED)
export const failed420 = at(420, FAILED)
export const failed800 = at(800, FAILED)
