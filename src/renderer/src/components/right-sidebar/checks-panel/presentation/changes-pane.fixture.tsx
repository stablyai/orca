import {
  defineFixture,
  type ComponentFixture
} from '../../../../component-fixtures/component-fixture'
import { cn } from '@/lib/class-names'
import { gitHubPRFileToBranchEntry } from '@/components/github/pr-file-diff-mapping'
import type {
  GitHubPRFile,
  GitHubPRFileContents
} from '#shared/github/pull-requests/pull-request-types'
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

const PULL_REQUEST = {
  repoId: 'fixture-repo',
  repoPath: '/fixture',
  prNumber: 12,
  baseSha: '0000000000000000000000000000000000000001',
  headSha: '0000000000000000000000000000000000000002'
}

const UNCHANGED = [
  '  const { review, checks } = usePullRequestReview(worktreeId)',
  "  const isOpen = review.state === 'open'",
  '  useEffect(() => {',
  '    if (!review.number) return',
  '    void refreshReview({ worktreeId, force: false })',
  '  }, [review.number, worktreeId])',
  '',
  '  // Folder workspaces have no branch of their own.',
  '  if (checks.length === 0) {',
  '    return null',
  '  }'
]
const REMOVED = [
  '  const age = new Date(review.createdAt).toLocaleString()',
  '      <h2 className="text-xs">{title}</h2>',
  '      <Button className="w-full" onClick={onMerge}>Merge</Button>'
]
const ADDED = [
  '  const age = formatPullRequestAge(review.createdAt, { short: true })',
  "  const canMerge = isOpen && checks.every((check) => check.conclusion === 'success')",
  '      <PullRequestTitle title={review.title} number={review.number} onEdit={() => setEditing(true)} />',
  '    setEditing(false)'
]
const take = (lines: string[], count: number, from: number): string[] =>
  Array.from({ length: count }, (_, index) => lines[(from + index) % lines.length])

/** Three changed places with unchanged lines around them, adding up to the file's counts. */
function contentsOf({ status, additions, deletions }: GitHubPRFile): [string, string] {
  if (status === 'added' || status === 'removed') {
    const only = `${take([...UNCHANGED, ...ADDED], additions + deletions, 0).join('\n')}\n`
    return status === 'added' ? ['', only] : [only, '']
  }
  const share = (total: number, part: number): number =>
    Math.round((total * (part + 1)) / 3) - Math.round((total * part) / 3)
  const original = take(UNCHANGED, 33, 0)
  const modified = [...original]
  for (const part of [0, 1, 2]) {
    const after = take(UNCHANGED, [54, 14, 51][part], part)
    original.push(...take(REMOVED, share(deletions, part), part), ...after)
    modified.push(...take(ADDED, share(additions, part), part), ...after)
  }
  return [`${original.join('\n')}\n`, `${modified.join('\n')}\n`]
}

type FileContentsRequest = Parameters<typeof window.api.gh.prFileContents>[0]
type ReadContents = (request: FileContentsRequest) => Promise<GitHubPRFileContents>

const readContents =
  (files: readonly GitHubPRFile[], change: Partial<GitHubPRFileContents> = {}): ReadContents =>
  async ({ path }) => {
    const read = files.find((candidate) => candidate.path === path)
    const [original, modified] = read ? contentsOf(read) : ['', '']
    return { original, modified, originalIsBinary: false, modifiedIsBinary: false, ...change }
  }
const stubReads = (read: ReadContents) => (): void => {
  Reflect.set(window.api, 'gh', { ...window.api.gh, prFileContents: read })
}

const NO_DIFF = [
  file('src/i18n/catalog.json', 'added', 12_400, 0),
  file('docs/pull-request-sidebar.png', 'modified', 0, 0, { isBinary: true }),
  file(`${PRESENTATION}/review-title.tsx`, 'renamed', 0, 0, {
    oldPath: `${PRESENTATION}/checks-panel-title.tsx`
  }),
  file('scripts/check-reviews.sh', 'modified', 0, 0),
  file('src/shared/generated-schema.ts', 'modified', 4200, 3100)
]
const READING = [
  file(`${PRESENTATION}/checks-pane.tsx`, 'modified', 8, 2),
  file(`${PRESENTATION}/activity-pane.tsx`, 'modified', 4, 1)
]
const readNoDiff: ReadContents = (request) => {
  if (request.path.endsWith('checks-pane.tsx')) {
    return Promise.reject(new Error('GitHub rate limit reached. Try again in 12 minutes.'))
  }
  if (request.path.endsWith('activity-pane.tsx')) {
    return new Promise(() => {})
  }
  const same = `${UNCHANGED.join('\n')}\n`
  return readContents([], {
    original: same,
    modified: same,
    modifiedTooLarge: request.path.endsWith('schema.ts')
  })(request)
}

const PICTURE = (color: string): string =>
  btoa(
    `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"><rect width="96" height="96" rx="20" fill="${color}"/></svg>`
  )
/** The worktree is on the review's head, so its own Git answers. */
const stubWorktreeReads = (): void => {
  const branchDiff: typeof window.api.git.branchDiff = async ({ filePath }) => {
    const read = FEW.find((candidate) => candidate.path === filePath)
    const [originalContent, modifiedContent] = read ? contentsOf(read) : ['', '']
    return filePath.endsWith('.png')
      ? {
          kind: 'binary',
          isImage: true,
          mimeType: 'image/svg+xml',
          originalContent: PICTURE('gray'),
          modifiedContent: PICTURE('green'),
          originalIsBinary: true,
          modifiedIsBinary: true
        }
      : {
          kind: 'text',
          originalContent,
          modifiedContent,
          originalIsBinary: false,
          modifiedIsBinary: false
        }
  }
  Reflect.set(window.api, 'git', { ...window.api.git, branchDiff })
}

type State = Partial<React.ComponentProps<typeof ChangesPane>>
type Interact = ComponentFixture['interact']

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 900))

const at = (
  width: number,
  state: State = {},
  interact: Interact = settle,
  setup: () => void = stubReads(readContents([...FEW, ...MANY]))
): ComponentFixture =>
  defineFixture({
    width: width + FRAME_PADDING,
    setup,
    interact,
    render: () => (
      <div className={cn('bg-sidebar', state.files === NO_DIFF ? 'h-[826px]' : 'h-[560px]')}>
        <ChangesPane
          reviewKey="fixture"
          files={FEW}
          onRetry={() => {}}
          target={{
            worktreeId: 'fixture-worktree',
            worktreePath: '/fixture',
            branchCompare: null,
            pullRequest: PULL_REQUEST
          }}
          onViewedChange={() => Promise.resolve(true)}
          {...state}
        />
      </div>
    )
  })

const press =
  (selector: string): Interact =>
  async (frame) => {
    frame.querySelector<HTMLElement>(selector)?.click()
    await settle()
  }
const openMenu = press('[aria-haspopup="dialog"]')
const foldAll = press('[aria-label="Collapse all"]')

const openHidden: Interact = async (frame) => {
  await settle()
  const diff = frame.querySelector('diffs-container')?.shadowRoot
  diff?.querySelector<HTMLElement>('[data-gutter] [data-expand-button]')?.click()
  await settle()
}

const GITLAB = {
  files: FEW.map(gitHubPRFileToBranchEntry).toReversed(),
  onViewedChange: undefined,
  target: {
    worktreeId: 'fixture-worktree',
    worktreePath: '/fixture',
    pullRequest: null,
    placement: { executionHostId: 'local' as const },
    branchCompare: {
      baseRef: 'main',
      baseOid: PULL_REQUEST.baseSha,
      compareRef: 'HEAD',
      headOid: PULL_REQUEST.headSha,
      mergeBase: PULL_REQUEST.baseSha,
      changedFiles: FEW.length,
      status: 'ready' as const
    }
  }
}
const MANY_FILES = { files: MANY }
const EMPTY = { files: [] }
const LOADING = { files: null }
const FAILED = { files: null, error: 'GitHub rate limit reached. Try again in 12 minutes.' }

export const github220 = at(220)
export const github260 = at(260)
export const github350 = at(350)
export const github420 = at(420)
export const github800 = at(800)
export const gitlab220 = at(220, GITLAB, settle, stubWorktreeReads)
export const gitlab260 = at(260, GITLAB, settle, stubWorktreeReads)
export const gitlab350 = at(350, GITLAB, settle, stubWorktreeReads)
export const gitlab420 = at(420, GITLAB, settle, stubWorktreeReads)
export const gitlab800 = at(800, GITLAB, settle, stubWorktreeReads)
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
export const opened220 = at(220, MANY_FILES, openHidden)
export const opened260 = at(260, MANY_FILES, openHidden)
export const opened350 = at(350, MANY_FILES, openHidden)
export const opened420 = at(420, MANY_FILES, openHidden)
export const opened800 = at(800, MANY_FILES, openHidden)
export const noDiff220 = at(220, { files: NO_DIFF }, settle, stubReads(readNoDiff))
export const noDiff260 = at(260, { files: NO_DIFF }, settle, stubReads(readNoDiff))
export const noDiff350 = at(350, { files: NO_DIFF }, settle, stubReads(readNoDiff))
export const noDiff420 = at(420, { files: NO_DIFF }, settle, stubReads(readNoDiff))
export const noDiff800 = at(800, { files: NO_DIFF }, settle, stubReads(readNoDiff))
export const reading220 = at(220, { files: READING }, settle, stubReads(readNoDiff))
export const reading260 = at(260, { files: READING }, settle, stubReads(readNoDiff))
export const reading350 = at(350, { files: READING }, settle, stubReads(readNoDiff))
export const reading420 = at(420, { files: READING }, settle, stubReads(readNoDiff))
export const reading800 = at(800, { files: READING }, settle, stubReads(readNoDiff))
